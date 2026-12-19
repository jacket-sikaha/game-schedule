import { GAME_LABELS, ICS_GAME_KEYS, type IcsGameKey } from '@/ical/generator.mjs';

/** 所有游戏的上游时间都按北京时间（Asia/Shanghai）书写，MCP 输出保持同一时区。 */
export const MCP_TIMEZONE = 'Asia/Shanghai';

export interface McpGameInfo {
	key: IcsGameKey;
	name: string;
	timezone: typeof MCP_TIMEZONE;
}

/** 对外暴露的游戏列表：直接复用 iCal 的 key 顺序和中文名，避免两处名单漂移。 */
export const MCP_GAMES: readonly McpGameInfo[] = ICS_GAME_KEYS.map((key) => ({
	key,
	name: GAME_LABELS[key],
	timezone: MCP_TIMEZONE,
}));

const GAME_KEY_BY_ALIAS: ReadonlyMap<string, IcsGameKey> = new Map(
	MCP_GAMES.flatMap((game) => [
		[game.key.toLowerCase(), game.key] as const,
		[game.name.trim().toLowerCase(), game.key] as const,
	]),
);

/** 接受英文 key（大小写不敏感）或 list_games 返回的中文名；不认识的返回 undefined。 */
export const resolveGameKey = (input: string): IcsGameKey | undefined => {
	const normalized = String(input ?? '').trim().toLowerCase();
	if (!normalized) return undefined;
	return GAME_KEY_BY_ALIAS.get(normalized);
};

/** 报错时给模型看的可选值清单，例如 `genshin（原神）、starrail（星穹铁道）…`。 */
export const MCP_GAME_KEYS_TEXT = MCP_GAMES.map((game) => `${game.key}（${game.name}）`).join('、');