import { PCR_SNAPSHOT_KEY } from './parser.mjs';

/**
 * /pcr 只需要读 KV：快照由 GitHub Actions（scripts/refresh-pcr.mjs）写入，
 * Worker 运行时不直连 B 站。与 iCal 共用 ICS_KV 命名空间，只是 key 不同。
 */
export interface PcrEnv {
	ICS_KV?: KVNamespace;
}

/** 快照超过这个时间没刷新就标记 stale：Actions 可能停了，数据仍是最后一次成功的。 */
const PCR_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const PCR_EMPTY_BODY = JSON.stringify({ code: 200, data: [] });

/**
 * 响应窗口：接口最多返回最近 45 天内仍算“当下”的活动。
 * 快照本身保留 90 天回填（parser.mjs 的 PCR_WINDOW_DAYS），这里在 Worker 读路径上再收一次口，
 * 口径按 end_time：end_time >= now - 45 天就保留（进行中、未来都保留），
 * end_time 早于窗口或解析不了的条目不返回。窗口按回源请求时间计算（边缘缓存 TTL 300 秒，最多约 5 分钟粒度），不依赖快照重写。
 */
export const PCR_RESPONSE_WINDOW_DAYS = 45;
const PCR_RESPONSE_WINDOW_MS = PCR_RESPONSE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const BEIJING_TIME_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;

/** 解析器输出的是北京时间 `YYYY-MM-DD HH:MM`；按 +08:00 换成毫秒时间戳，格式不符返回 NaN。 */
export const parseBeijingTime = (value: unknown): number => {
	if (typeof value !== 'string') return Number.NaN;
	const m = BEIJING_TIME_RE.exec(value.trim());
	if (!m) return Number.NaN;
	const year = +m[1];
	const month = +m[2];
	const day = +m[3];
	const hour = +m[4];
	const minute = +m[5];
	if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return Number.NaN;
	const utc = new Date(0);
	utc.setUTCFullYear(year, month - 1, day);
	utc.setUTCHours(hour, minute, 0, 0);
	// 拒绝 2026-02-31 这类会被 Date 自动进位的日期。
	if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return Number.NaN;
	return utc.getTime() - BEIJING_OFFSET_MS;
};

/** 只保留 end_time >= now - 45 天的条目；end_time 缺失或解析不了的按“无法确认在窗口内”丢弃。 */
export const filterRecentPcrItems = <T extends { end_time?: unknown }>(items: T[], nowMs: number): T[] => {
	const cutoff = nowMs - PCR_RESPONSE_WINDOW_MS;
	return items.filter((item) => {
		const endMs = parseBeijingTime(item?.end_time);
		return Number.isFinite(endMs) && endMs >= cutoff;
	});
};

/** 空/异常统一回 { code: 200, data: [] }；空 data 会被 applyWorkerCachePolicy 显式标成 no-store。 */
const emptyResponse = (): Response =>
	new Response(PCR_EMPTY_BODY, {
		headers: { 'Content-Type': 'application/json' },
	});

interface PcrSnapshotShape {
	generatedAt?: unknown;
	items?: unknown;
}

export const getPcrResponse = async (env: PcrEnv): Promise<Response> => {
	const kv = env?.ICS_KV;
	if (!kv) return emptyResponse();

	let raw: string | null;
	try {
		// cacheTtl 与 iCal 读路径一致：KV 边缘缓存 5 分钟，过期后回源。
		raw = await kv.get(PCR_SNAPSHOT_KEY, { type: 'text', cacheTtl: 300 });
	} catch (error) {
		console.error('pcr snapshot read failed', error);
		return emptyResponse();
	}
	if (!raw) return emptyResponse();

	let snapshot: PcrSnapshotShape;
	try {
		snapshot = JSON.parse(raw) as PcrSnapshotShape;
	} catch {
		return emptyResponse();
	}
	const items = snapshot?.items;
	if (!Array.isArray(items) || items.length === 0) return emptyResponse();

	const now = Date.now();
	const generatedAt = typeof snapshot.generatedAt === 'string' ? snapshot.generatedAt : '';
	const generatedMs = generatedAt ? Date.parse(generatedAt) : Number.NaN;
	const stale = !Number.isFinite(generatedMs) || now - generatedMs > PCR_STALE_AFTER_MS;

	// 快照是 90 天回填，接口只给最近 45 天；过滤后为空时照样走这里，由缓存策略标 no-store。
	const visible = filterRecentPcrItems(items as { end_time?: unknown }[], now);

	// 不自己写 Cache-Control：Workers Caching 的 TTL / SWR / stale-if-error 由
	// applyWorkerCachePolicy 按 cache-policy.ts 里的 pcr: 300 统一处理。
	const headers = new Headers({ 'Content-Type': 'application/json' });
	if (generatedAt) headers.set('X-PCR-Source-Refreshed-At', generatedAt);
	if (stale) headers.set('X-PCR-Stale', 'true');

	return new Response(JSON.stringify({ code: 200, data: visible, ...(stale ? { stale: true } : {}) }), { headers });
};
