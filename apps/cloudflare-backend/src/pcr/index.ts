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

	const generatedAt = typeof snapshot.generatedAt === 'string' ? snapshot.generatedAt : '';
	const generatedMs = generatedAt ? Date.parse(generatedAt) : Number.NaN;
	const stale = !Number.isFinite(generatedMs) || Date.now() - generatedMs > PCR_STALE_AFTER_MS;

	// 不自己写 Cache-Control：Workers Caching 的 TTL / SWR / stale-if-error 由
	// applyWorkerCachePolicy 按 cache-policy.ts 里的 pcr: 300 统一处理。
	const headers = new Headers({ 'Content-Type': 'application/json' });
	if (generatedAt) headers.set('X-PCR-Source-Refreshed-At', generatedAt);
	if (stale) headers.set('X-PCR-Stale', 'true');

	return new Response(JSON.stringify({ code: 200, data: items, ...(stale ? { stale: true } : {}) }), { headers });
};
