import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { GAME_LABELS, type IcsGameKey } from '@/ical/generator.mjs';
import { loadGamePayload } from '@/ical/index';
import { buildEvents, parseBoundary } from './events';
import { MCP_GAME_KEYS_TEXT, MCP_GAMES, MCP_TIMEZONE, resolveGameKey } from './games';

const READ_ONLY_ANNOTATIONS = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
};

const textResult = (text: string, isError = false) => ({
	content: [{ type: 'text' as const, text }],
	...(isError ? { isError: true } : {}),
});

const TIME_FORMAT_HINT = '支持 YYYY-MM-DD 或 YYYY-MM-DD HH:mm（北京时间 Asia/Shanghai），也可使用带时区的 ISO 8601 时间。';

/**
 * 每个 MCP 请求创建一个只读 McpServer。工具直接调用与 iCal 共用的游戏加载器，
 * 不经过公网自请求，也不读写任何会话状态。
 */
export const buildMcpServer = (env: Env): McpServer => {
	const server = new McpServer({ name: 'game-events-calendar', version: '0.1.0' });

	server.registerTool(
		'list_games',
		{
			title: '列出支持的游戏',
			description:
				'列出本服务支持的游戏及其 key、中文名和时区。调用 get_events 前先用它确认 game 参数。',
			inputSchema: z.object({}),
			annotations: READ_ONLY_ANNOTATIONS,
		},
		() => textResult(JSON.stringify({ timezone: MCP_TIMEZONE, games: MCP_GAMES })),
	);

	server.registerTool(
		'get_events',
		{
			title: '获取游戏活动列表',
			description:
				'获取指定游戏的活动/公告列表（真实活动数据，不含 iCal 日历）。时间均为北京时间 Asia/Shanghai。可按时间范围、状态过滤；默认不返回正文，需要时把 include_content 设为 true。',
			inputSchema: z.object({
				game: z.string().describe('游戏 key（见 list_games），例如 genshin；也接受 list_games 返回的中文名'),
				from: z.string().optional().describe(`只保留在此时间之后仍未结束的活动。${TIME_FORMAT_HINT}`),
				to: z.string().optional().describe(`只保留在此时间之前已开始的活动。${TIME_FORMAT_HINT}`),
				status: z
					.enum(['ongoing', 'upcoming', 'ended'])
					.optional()
					.describe('按状态过滤：ongoing 进行中、upcoming 未开始、ended 已结束'),
				include_content: z
					.boolean()
					.optional()
					.describe('是否返回活动正文纯文本，默认 false；单条最多 800 字，超出会截断并标记 content_truncated'),
			}),
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async (args) => {
			const gameKey = resolveGameKey(args.game);
			if (!gameKey) {
				return textResult(`未知游戏 "${args.game}"。可用游戏：${MCP_GAME_KEYS_TEXT}`, true);
			}

			const fromText = args.from?.trim() || undefined;
			const toText = args.to?.trim() || undefined;
			const fromMs = fromText === undefined ? null : parseBoundary(fromText, 'from');
			if (fromText !== undefined && fromMs === null) {
				return textResult(`无法识别 from="${fromText}"。${TIME_FORMAT_HINT}`, true);
			}
			const toMs = toText === undefined ? null : parseBoundary(toText, 'to');
			if (toText !== undefined && toMs === null) {
				return textResult(`无法识别 to="${toText}"。${TIME_FORMAT_HINT}`, true);
			}
			if (fromMs !== null && toMs !== null && fromMs > toMs) {
				return textResult('from 不能晚于 to。', true);
			}

			try {
				const payload = await loadGamePayload(gameKey, env, {
					// MCP 是未缓存的同步请求，原神正文校准沿用 /genshin 路由的短预算。
					genshin: { contentTimeoutMs: 3_000, contentRetries: 0 },
				});
				const result = buildEvents({
					game: gameKey,
					payload,
					from: fromText,
					to: toText,
					status: args.status,
					includeContent: args.include_content ?? false,
				});
				return textResult(
					JSON.stringify({
						game: gameKey,
						name: GAME_LABELS[gameKey as IcsGameKey],
						timezone: MCP_TIMEZONE,
						total: result.total,
						count: result.events.length,
						events: result.events,
					}),
				);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.error(`[mcp] get_events failed for ${gameKey}: ${message}`);
				return textResult(`获取 ${gameKey} 活动失败：${message}`, true);
			}
		},
	);

	return server;
};