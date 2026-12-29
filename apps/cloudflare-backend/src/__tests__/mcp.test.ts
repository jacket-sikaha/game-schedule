import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest } from '../mcp/handler';
import { buildEvents, CONTENT_MAX_CHARS, parseBoundary, parseEventTime, toPlainText } from '../mcp/events';
import { MCP_GAME_KEYS_TEXT, MCP_GAMES, resolveGameKey } from '../mcp/games';

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const formatShanghai = (ms: number): string =>
	new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');

const nowMs = Date.now();
const upcomingStart = formatShanghai(nowMs + 5 * DAY_MS);
const endedStart = formatShanghai(nowMs - 10 * DAY_MS);
const endedEnd = formatShanghai(nowMs - 5 * DAY_MS);
const ongoingStart = formatShanghai(nowMs - 2 * DAY_MS);
const ongoingEnd = formatShanghai(nowMs + 2 * DAY_MS);

const starrailPayload = {
	data: {
		list: [
			{
				type_id: 4,
				list: [
					{
						ann_id: 101,
						title: 'Predator',
						start_time: ongoingStart,
						end_time: ongoingEnd,
						banner: '//img.example.com/a.png',
						url: 'https://example.com/a',
						content: '<p>Hello&nbsp;<b>world</b></p><script>bad()</script>',
					},
					{ ann_id: 102, title: 'Upcoming', start_time: upcomingStart },
					{ ann_id: 103, title: 'Ended', start_time: endedStart, end_time: endedEnd },
				],
			},
			{ type_id: 1, list: [{ title: 'not the activity group' }] },
		],
	},
};

const stubUpstream = (payload: unknown = starrailPayload) => {
	const mock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(payload), {
		status: 200,
		headers: { 'content-type': 'application/json' },
	}));
	vi.stubGlobal('fetch', mock);
	return mock;
};

const makeEnv = (overrides: Record<string, unknown> = {}): Env => ({
	VITE_STARRAIL_API: 'https://upstream.test/starrail',
	MCP_RATE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
	...overrides,
}) as unknown as Env;

const postMcp = (body: unknown, env: Env, ip: string | null = '1.2.3.4') => {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Accept: 'application/json, text/event-stream',
	};
	if (ip !== null) headers['CF-Connecting-IP'] = ip;
	return handleMcpRequest(
		new Request('http://localhost/mcp', { method: 'POST', headers, body: JSON.stringify(body) }),
		env,
	);
};

const readRpc = async (response: Response): Promise<any> => {
	const contentType = response.headers.get('content-type') ?? '';
	if (contentType.includes('text/event-stream')) {
		const text = await response.text();
		const dataLines = text
			.split(/\r?\n/)
			.filter((line) => line.startsWith('data:'))
			.map((line) => line.slice(5).trim())
			.filter(Boolean);
		expect(dataLines.length).toBeGreaterThan(0);
		return JSON.parse(dataLines[dataLines.length - 1]);
	}
	return response.json();
};

const callTool = async (name: string, args: Record<string, unknown>, env: Env, ip = '1.2.3.4') => {
	const response = await postMcp(
		{ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } },
		env,
		ip,
	);
	const rpc = await readRpc(response);
	return { response, rpc };
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('MCP games', () => {
	it('复用 iCal 的 16 个游戏名单并排除 pcr', () => {
		expect(MCP_GAMES).toHaveLength(16);
		expect(MCP_GAMES[0]).toEqual({ key: 'genshin', name: '原神', timezone: 'Asia/Shanghai' });
		expect(MCP_GAMES.map((game) => game.key)).not.toContain('pcr');
		expect(MCP_GAME_KEYS_TEXT).toContain('genshin（原神）');
	});

	it('接受英文 key、中文名和大小写/空白差异', () => {
		expect(resolveGameKey('GENSHIN')).toBe('genshin');
		expect(resolveGameKey('  ba-jp ')).toBe('ba-jp');
		expect(resolveGameKey('星穹铁道')).toBe('starrail');
		expect(resolveGameKey(' 原神 ')).toBe('genshin');
		expect(resolveGameKey('NARUTO')).toBe('naruto');
		expect(resolveGameKey('火影忍者手游')).toBe('naruto');
		expect(resolveGameKey('燕云十六声')).toBe('yanyun');
		expect(resolveGameKey('')).toBeUndefined();
		expect(resolveGameKey('pcr')).toBeUndefined();
		expect(resolveGameKey('unknown-game')).toBeUndefined();
	});
});

describe('MCP 时间与正文解析', () => {
	it('按北京时间解析本地时间、秒和带时区 ISO 时间', () => {
		expect(parseEventTime('2026-11-27 12:00')).toBe(Date.UTC(2026, 10, 27, 4, 0, 0));
		expect(parseEventTime('2026/11/27 12:00:30')).toBe(Date.UTC(2026, 10, 27, 4, 0, 30));
		expect(parseEventTime('2026-11-27T12:00:00+08:00')).toBe(Date.UTC(2026, 10, 27, 4, 0, 0));
		expect(parseEventTime('not-a-date')).toBeNull();
		expect(parseEventTime('2025-02-30 10:00')).toBeNull();
		expect(parseEventTime('')).toBeNull();
		expect(parseEventTime(123 as unknown as string)).toBeNull();
	});

	it('日期边界只写日期时覆盖北京时间全天', () => {
		const from = parseBoundary('2026-11-27', 'from');
		const to = parseBoundary('2026-11-27', 'to');
		expect(from).toBe(Date.UTC(2026, 10, 26, 16, 0, 0));
		expect(to).toBe(from! + DAY_MS - 1);
		expect(parseBoundary('2026-11-27 12:00', 'from')).toBe(Date.UTC(2026, 10, 27, 4, 0, 0));
		expect(parseBoundary('', 'from')).toBeNull();
		expect(parseBoundary('2025-02-30', 'to')).toBeNull();
	});

	it('正文去 HTML 标签、解实体并压空白', () => {
		expect(
			toPlainText('<p>Hello&nbsp;<b>world</b><br/>line &#x4e2d;&#25991; &unknown;</p><style>p{}</style>'),
		).toBe('Hello world line 中文 &unknown;');
		expect(toPlainText('<p> </p>')).toBeUndefined();
		expect(toPlainText(undefined)).toBeUndefined();
	});
});

describe('MCP buildEvents', () => {
	const payload = {
		data: [
			{
				id: 1,
				title: 'Predator',
				start_time: '2026-11-27 12:00',
				end_time: '2026-11-28 12:00',
				banner: '//img.example.com/a.png',
				url: 'https://example.com/a',
				content: '<p>Hello&nbsp;<b>world</b></p>',
				isEnd: false,
				range: ' 限定 ',
			},
			{ ann_id: 2, title: 'Upcoming', start_time: '2026-11-29 12:00' },
			{
				id: 3,
				title: 'Ended',
				start_time: '2026-11-25 12:00',
				end_time: '2026-11-26 23:59',
				description: 'old event',
			},
			{ id: 4, title: 'No start', end_time: '2026-11-28 12:00' },
			{ id: 5, start_time: '2026-11-27 12:00' },
			{ id: 6, title: 'Bad start', start_time: 'invalid-date' },
		],
	};
	const now = parseEventTime('2026-11-27 18:00')!;

	it('计算状态、排序并透传/规范化字段', () => {
		const result = buildEvents({ game: 'starrail', payload, now });
		expect(result.total).toBe(4);
		expect(result.events.map((event) => event.title)).toEqual(['Ended', 'Predator', 'Upcoming', 'Bad start']);
		expect(result.events.map((event) => event.status)).toEqual(['ended', 'ongoing', 'upcoming', 'unknown']);
		expect(result.events[1]).toMatchObject({
			id: 1,
			title: 'Predator',
			start_time: '2026-11-27 12:00',
			end_time: '2026-11-28 12:00',
			banner: 'https://img.example.com/a.png',
			linkUrl: 'https://example.com/a',
			isEnd: false,
			range: '限定',
		});
		expect(result.events[1].content).toBeUndefined();
		expect(result.events[0].id).toBe(3);
		expect(result.events[2].id).toBe(2);
		expect(result.events[2].end_time).toBeUndefined();
		expect(result.events[3].id).toBe(6);
		expect(result.events[3].status).toBe('unknown');
	});

	it('按 status 和重叠时间区间过滤', () => {
		expect(buildEvents({ game: 'starrail', payload, now, status: 'ended' }).events.map((e) => e.title)).toEqual(['Ended']);
		expect(buildEvents({ game: 'starrail', payload, now, from: '2026-11-27' }).events.map((e) => e.title)).toEqual(['Predator', 'Upcoming']);
		expect(buildEvents({ game: 'starrail', payload, now, to: '2026-11-27' }).events.map((e) => e.title)).toEqual(['Ended', 'Predator']);
		expect(
			buildEvents({ game: 'starrail', payload, now, from: '2026-11-27', to: '2026-11-27' }).events.map((e) => e.title),
		).toEqual(['Predator']);
		expect(buildEvents({ game: 'starrail', payload, now, from: '2026-11-27 12:00' }).events.map((e) => e.title)).toEqual([
			'Predator',
			'Upcoming',
		]);
	});

	it('includeContent 控制正文返回并截断超长正文', () => {
		const withContent = buildEvents({ game: 'starrail', payload, now, includeContent: true });
		expect(withContent.events[1].content).toBe('Hello world');
		expect(withContent.events[0].content).toBe('old event');
		expect(withContent.events[1].content_truncated).toBeUndefined();

		const longText = '字'.repeat(CONTENT_MAX_CHARS + 20);
		const long = buildEvents({
			game: 'starrail',
			payload: { data: [{ id: 9, title: 'Long', start_time: '2026-11-27 12:00', content: longText }] },
			now,
			includeContent: true,
		});
		expect(long.events[0].content).toBe(`${'字'.repeat(CONTENT_MAX_CHARS)}…`);
		expect(long.events[0].content_truncated).toBe(true);
	});

	it('上游没有 id 时生成与标题绑定的稳定 id', () => {
		const first = buildEvents({
			game: 'starrail',
			payload: { data: [{ title: '  Stable   Title ', start_time: '2026-11-27 12:00' }] },
			now,
		}).events[0].id;
		const second = buildEvents({
			game: 'starrail',
			payload: { data: [{ title: 'stable title', start_time: '2026-11-28 12:00' }] },
			now,
		}).events[0].id;
		expect(typeof first).toBe('string');
		expect(first).toBe(second);
		expect(first).toMatch(/^starrail_[0-9a-f]{8}$/);
	});
});

describe('MCP HTTP handler', () => {
	it('initialize 与 tools/list 返回 JSON-RPC 结果并强制 no-store', async () => {
		const env = makeEnv();
		const initResponse = await postMcp(
			{
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params: {
					protocolVersion: '2025-06-18',
					capabilities: {},
					clientInfo: { name: 'vitest', version: '1.0.0' },
				},
			},
			env,
		);
		expect(initResponse.status).toBe(200);
		expect(initResponse.headers.get('cache-control')).toBe('no-store');
		const initRpc = await readRpc(initResponse);
		expect(initRpc.result.serverInfo).toMatchObject({ name: 'game-events-calendar', version: '0.1.0' });

		const listResponse = await postMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, env);
		expect(listResponse.status).toBe(200);
		expect(listResponse.headers.get('cache-control')).toBe('no-store');
		const listRpc = await readRpc(listResponse);
		expect(listRpc.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['list_games', 'get_events']);
		const getEvents = listRpc.result.tools.find((tool: { name: string }) => tool.name === 'get_events');
		expect(getEvents.inputSchema.required).toEqual(['game']);
		expect(getEvents.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
	});

	it('list_games 返回 16 个游戏和时区', async () => {
		const env = makeEnv();
		const { response, rpc } = await callTool('list_games', {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const payload = JSON.parse(rpc.result.content[0].text);
		expect(payload.timezone).toBe('Asia/Shanghai');
		expect(payload.games).toHaveLength(16);
		expect(payload.games[0]).toEqual({ key: 'genshin', name: '原神', timezone: 'Asia/Shanghai' });
	});

	it('get_events 支持中文别名、status 过滤和 include_content', async () => {
		const fetchMock = stubUpstream();
		const env = makeEnv();
		const { response, rpc } = await callTool(
			'get_events',
			{ game: '星穹铁道', status: 'ongoing', include_content: true },
			env,
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(rpc.result.isError).toBeUndefined();
		const payload = JSON.parse(rpc.result.content[0].text);
		expect(payload).toMatchObject({ game: 'starrail', name: '星穹铁道', timezone: 'Asia/Shanghai', total: 3, count: 1 });
		expect(payload.events[0]).toMatchObject({
			id: 101,
			title: 'Predator',
			status: 'ongoing',
			banner: 'https://img.example.com/a.png',
			linkUrl: 'https://example.com/a',
			content: 'Hello world',
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(String(fetchMock.mock.calls[0][0])).toBe('https://upstream.test/starrail');
	});

	it('get_events 默认不返回正文，并支持 from/to 过滤', async () => {
		stubUpstream();
		const env = makeEnv();
		const { rpc } = await callTool('get_events', { game: 'STARRAIL', status: 'upcoming' }, env);
		const payload = JSON.parse(rpc.result.content[0].text);
		expect(payload.count).toBe(1);
		expect(payload.events[0].title).toBe('Upcoming');
		expect(payload.events[0].content).toBeUndefined();

		const today = formatShanghai(Date.now()).slice(0, 10);
		const filtered = await callTool('get_events', { game: 'starrail', from: today, to: today }, env);
		const filteredPayload = JSON.parse(filtered.rpc.result.content[0].text);
		expect(filteredPayload.events.map((event: { title: string }) => event.title)).toEqual(['Predator']);
	});

	it('未知游戏、非法时间和反向区间返回工具错误', async () => {
		const env = makeEnv();
		const unknown = await callTool('get_events', { game: 'pcr' }, env);
		expect(unknown.rpc.result.isError).toBe(true);
		expect(unknown.rpc.result.content[0].text).toContain('未知游戏');
		expect(unknown.rpc.result.content[0].text).toContain('genshin（原神）');

		const badFrom = await callTool('get_events', { game: 'starrail', from: 'not-a-date' }, env);
		expect(badFrom.rpc.result.isError).toBe(true);
		expect(badFrom.rpc.result.content[0].text).toContain('无法识别 from');

		const badTo = await callTool('get_events', { game: 'starrail', to: '2025-02-30' }, env);
		expect(badTo.rpc.result.isError).toBe(true);
		expect(badTo.rpc.result.content[0].text).toContain('无法识别 to');

		const reversed = await callTool('get_events', { game: 'starrail', from: '2026-11-28', to: '2026-11-27' }, env);
		expect(reversed.rpc.result.isError).toBe(true);
		expect(reversed.rpc.result.content[0].text).toContain('from 不能晚于 to');
	});

	it('上游失败时返回工具错误且响应 no-store', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const env = makeEnv();
		const { response, rpc } = await callTool('get_events', { game: 'starrail' }, env);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(rpc.result.isError).toBe(true);
		expect(rpc.result.content[0].text).toContain('获取 starrail 活动失败');
		expect(rpc.result.content[0].text).toContain('500');
	});

	it('超过入口限流时返回 429 JSON-RPC 错误', async () => {
		const limit = vi.fn(async () => ({ success: false }));
		const env = makeEnv({ MCP_RATE_LIMITER: { limit } });
		const response = await postMcp({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, env, '203.0.113.9');
		expect(response.status).toBe(429);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(response.headers.get('retry-after')).toBe('60');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(limit).toHaveBeenCalledWith({ key: 'mcp:203.0.113.9' });
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32000, message: 'Too many requests, slow down' },
		});
	});

	it('缺少 CF-Connecting-IP 时用 unknown 作为限流 key，无绑定时跳过限流', async () => {
		const limit = vi.fn(async () => ({ success: true }));
		const env = makeEnv({ MCP_RATE_LIMITER: { limit } });
		const response = await postMcp({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, env, null);
		expect(response.status).toBe(200);
		expect(limit).toHaveBeenCalledWith({ key: 'mcp:unknown' });

		const noBinding = makeEnv({ MCP_RATE_LIMITER: undefined });
		const noBindingResponse = await postMcp({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, noBinding);
		expect(noBindingResponse.status).toBe(200);
	});

	it('限流器抛错时返回 500 JSON-RPC 内部错误', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const env = makeEnv({
			MCP_RATE_LIMITER: { limit: vi.fn(async () => { throw new Error('limiter down'); }) },
		});
		const response = await postMcp({ jsonrpc: '2.0', id: 6, method: 'tools/list' }, env);
		expect(response.status).toBe(500);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32603, message: 'Internal error' },
		});
	});

	it('GET /mcp 返回 405 且 no-store', async () => {
		const env = makeEnv();
		const response = await handleMcpRequest(new Request('http://localhost/mcp', { method: 'GET' }), env);
		expect(response.status).toBe(405);
		expect(response.headers.get('cache-control')).toBe('no-store');
	});
});
