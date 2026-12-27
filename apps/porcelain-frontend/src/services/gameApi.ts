import type { Activity, GameConfig, GameData } from "@/types";

export const BACKEND_URL = "https://gebc.lee-sikaha.cloudns.ch";

export const API_BASE = import.meta.env.DEV
  ? "/api"
  : BACKEND_URL.replace(/\/+$/, "");
const CACHE_TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 12_000;
const GAMEKEE_IMAGE_HOSTS = new Set([
  "cdnimg-v2.gamekee.com",
  "cdnimg.gamekee.com",
]);

interface CacheEntry {
  data: GameData;
  expiresAt: number;
}

const gameCache = new Map<string, CacheEntry>();
const inflightGames = new Map<string, Promise<GameData>>();

export const getCachedGameData = (gameId: string): GameData | undefined => {
  const cached = gameCache.get(gameId);
  if (!cached) return undefined;
  if (cached.expiresAt <= Date.now()) {
    gameCache.delete(gameId);
    return undefined;
  }
  return cached.data;
};

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const asId = (value: unknown): string => {
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim();
  }
  return "";
};

const extractRows = (payload: unknown): UnknownRecord[] => {
  if (Array.isArray(payload)) {
    return payload.filter(isRecord);
  }

  if (!isRecord(payload)) return [];

  const data = payload.data;
  if (Array.isArray(data)) return data.filter(isRecord);

  if (isRecord(data)) {
    if (Array.isArray(data.data)) return data.data.filter(isRecord);
    if (Array.isArray(data.list)) return data.list.filter(isRecord);
  }

  if (Array.isArray(payload.list)) return payload.list.filter(isRecord);
  return [];
};

const TIME_WITH_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const NUMERIC_DATE =
  /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const CHINESE_DATE =
  /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

const parseUtc8Time = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }

  const text = asString(value);
  if (!text) return null;

  if (TIME_WITH_ZONE.test(text)) {
    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? null : parsed;
  }

  const match = text.match(NUMERIC_DATE) ?? text.match(CHINESE_DATE);
  if (!match) return null;

  const [, year, month, day, hour = "0", minute = "0", second = "0"] = match;
  const parsed = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour) - 8,
    Number(minute),
    Number(second),
  );
  return Number.isNaN(parsed) ? null : parsed;
};

const normalizeImageUrl = (value: unknown): string | undefined => {
  let url = asString(value);
  if (!url) return undefined;

  if (url.startsWith("//")) {
    url = `https:${url}`;
  }

  try {
    const parsed = new URL(url);
    if (
      parsed.protocol === "https:" &&
      GAMEKEE_IMAGE_HOSTS.has(parsed.hostname)
    ) {
      return `${API_BASE}/gamekee-img?url=${encodeURIComponent(url)}`;
    }
    return parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
};

const normalizeLinkUrl = (value: unknown): string | undefined => {
  let url = asString(value);
  if (!url) return undefined;
  if (url.startsWith("//")) url = `https:${url}`;
  if (url.startsWith("http://")) url = `https://${url.slice(7)}`;
  return /^https:\/\//i.test(url) ? url : undefined;
};

const IGNORED_IDS: Record<string, Set<string>> = {
  genshin: new Set(["495", "1263", "423", "422", "762", "20835"]),
  starrail: new Set(["194", "183", "171", "187", "185", "203", "505"]),
};

const IGNORED_WORDS: Record<string, string[]> = {
  genshin: [
    "问卷调查",
    "防沉迷",
    "公平运营",
    "米游社",
    "专属工具",
    "社区一览",
    "有奖活动",
  ],
  starrail: [
    "问卷调查",
    "防沉迷",
    "公平运营",
    "米游社",
    "专属工具",
    "社群一览",
    "购买「无名客的奖章」",
  ],
};

const shouldIgnore = (gameId: string, rawId: string, title: string): boolean => {
  if (IGNORED_IDS[gameId]?.has(rawId)) return true;
  const words = IGNORED_WORDS[gameId];
  return Boolean(words?.some((word) => title.includes(word)));
};

const normalizeActivity = (
  game: GameConfig,
  raw: UnknownRecord,
): Activity | null => {
  const title = asString(raw.title);
  if (!title) return null;

  const startMs = parseUtc8Time(
    raw.start_time ?? raw.startTime ?? raw.start,
  );
  if (startMs === null) return null;

  const parsedEnd = parseUtc8Time(raw.end_time ?? raw.endTime ?? raw.end);
  const endMs = parsedEnd !== null ? parsedEnd : startMs;
  const rawId = asId(raw.id) || asId(raw.ann_id);

  if (shouldIgnore(game.id, rawId, title)) return null;

  const id =
    rawId ||
    `${game.id}:${title}:${Math.floor(startMs / 1000)}`;
  const tag =
    asString(raw.tag_label) ||
    asString(raw.tag) ||
    asString(raw.activity_kind_name) ||
    asString(raw.typeName) ||
    asString(raw.type) ||
    "活动";

  return {
    id,
    gameId: game.id,
    title,
    startMs,
    endMs: Math.max(startMs, endMs),
    tag,
    banner: normalizeImageUrl(raw.banner ?? raw.thumb ?? raw.image),
    linkUrl: normalizeLinkUrl(raw.linkUrl ?? raw.link ?? raw.url),
    description:
      asString(raw.description) || asString(raw.content) || undefined,
  };
};

export const fetchGameData = async (
  game: GameConfig,
  options: { force?: boolean } = {},
): Promise<GameData> => {
  const cached = options.force ? undefined : getCachedGameData(game.id);
  if (cached) return cached;

  if (!options.force) {
    const pending = inflightGames.get(game.id);
    if (pending) return pending;
  }

  const request = (async () => {
    const response = await fetch(`${API_BASE}/${game.id}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`接口返回 ${response.status}`);
    }

    const rows = extractRows(await response.json());
    const seen = new Set<string>();
    const activities: Activity[] = [];

    for (const row of rows) {
      const normalized = normalizeActivity(game, row);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      activities.push(normalized);
    }

    const data: GameData = { activities, rawCount: rows.length };
    gameCache.set(game.id, {
      data,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return data;
  })();

  inflightGames.set(game.id, request);
  try {
    return await request;
  } finally {
    if (inflightGames.get(game.id) === request) {
      inflightGames.delete(game.id);
    }
  }
};

export const getRequestErrorMessage = (error: unknown): string => {
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return "请求超时，请稍后重试";
  }
  if (error instanceof TypeError) return "网络连接失败";
  if (error instanceof Error && error.message) return error.message;
  return "数据加载失败";
};
