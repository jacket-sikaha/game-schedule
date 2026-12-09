import { CFArgs } from '@/router';
import dayjs from 'dayjs';
import { IRequest, json, RequestHandler, ResponseHandler } from 'itty-router';
import { getCachePolicy } from './cache-policy';
import {
	edgeCacheKey,
	getEdgeCache,
	staleCacheKey,
	STALE_TTL_SECONDS,
	withHeader,
	withStaleFallback,
} from './edge-cache';
import { getRedisClient } from './redis';

export { runBatch } from './batch';
export type { BatchFailure, BatchOptions, BatchResult } from './batch';
export { fetchJson } from './http';

export declare interface CalendarActivityResult {
	code: number;
	msg?: string;
	data: {
		id: number | string;
		title?: string;
		start_time: string;
		end_time: string;
		banner?: string;
		content?: string;
		range?: string;
		isEnd?: boolean;
		linkUrl?: string;
		[key: string]: any;
	}[];
}

export const TIME_FORMAT = 'YYYY-MM-DD HH:mm';

/**
 * 确定性活动 ID —— iCal 订阅 UID 稳定性的前置条件。
 *
 * 同一活动（gameKey + 上游 id + 标题）必须始终生成相同 id，
 * 绝不使用随机数 / 当前时间戳 / 数组下标兜底（见 docs/research/ical-feasibility.md §5.2：
 * 随机/时间戳 id 会导致订阅客户端每次刷新复制出一整套新事件）。
 *
 * 设计要点：
 * - 标题参与 hash：上游存在同 entryId 的多条活动（鸣潮实测 id 重复）、
 *   以及缺失 entryId 的条目（战双实测），标题能把它们区分开。
 * - 标题做空白符归一化（含全角空格），避免上游微调排版导致 id 漂移。
 * - 用同步 FNV-1a 而非 crypto.subtle：后者是异步 API，无法在同步 map 回调中使用；
 *   该实现与 docs/research/prototype/ics.mjs 中已验证的 makeUid 保持一致。
 */
export const stableId = (
	gameKey: string,
	upstreamId: number | string | null | undefined,
	title: string,
): string => {
	const normalizeTitle = (s: string) =>
		s.replace(/\s+/g, ' ').replace(/\u3000/g, ' ').trim().toLowerCase();
	const raw = `${gameKey}:${upstreamId ?? ''}:${normalizeTitle(String(title ?? ''))}`;
	let h = 0x811c9dc5;
	for (let i = 0; i < raw.length; i++) {
		h ^= raw.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return `${gameKey}_${h.toString(16).padStart(8, '0')}`;
};

export const getShanghaiDate = (date?: dayjs.ConfigType) => dayjs(date).tz('Asia/Shanghai');

const CACHE_STATUS_HEADER = 'Cache-Status';
/** Redis 只做 L2 兜底，命令级超时要短；外层再配合 commandTimeout。 */
const REDIS_GET_TIMEOUT_MS = 700;

const readRedis = async (key: string): Promise<CalendarActivityResult | null> => {
	const redis = getRedisClient();
	if (!redis) return null;
	try {
		const value = await Promise.race([
			redis.get(key),
			new Promise<null>((_, reject) =>
				setTimeout(() => reject(new Error('Redis get timeout')), REDIS_GET_TIMEOUT_MS),
			),
		]);
		return value ? (JSON.parse(value) as CalendarActivityResult) : null;
	} catch (error) {
		// Redis 是可选 L2，失败属于预期内的降级，不打印整段堆栈
		console.warn('Redis get skipped:', (error as Error)?.message ?? error);
		return null;
	}
};

const writeRedis = async (key: string, data: CalendarActivityResult, ttl: number) => {
	const redis = getRedisClient();
	if (!redis) return;
	try {
		await redis.set(key, JSON.stringify(data), 'EX', ttl);
	} catch (error) {
		console.warn('Redis set skipped:', (error as Error)?.message ?? error);
	}
};

/**
 * L1: Workers Cache（命中则整个 handler 不执行）
 * L2: Redis（仅策略表里标记为重接口的路由）
 */
export const checkCacheResults: RequestHandler<IRequest, CFArgs> = async (request: IRequest) => {
	const path = new URL(request.url).pathname.slice(1);
	const policy = getCachePolicy(path);
	const redisTtl = policy.redis ?? 0;

	if (policy.edge <= 0 && redisTtl <= 0) {
		request._cacheStatus = 'BYPASS';
		return;
	}

	if (policy.edge > 0) {
		const cache = getEdgeCache();
		const hit = cache ? await cache.match(edgeCacheKey(request)) : undefined;
		if (hit) {
			request._cacheStatus = 'HIT';
			return withHeader(hit, CACHE_STATUS_HEADER, 'HIT');
		}
	}

	if (redisTtl > 0) {
		const data = await readRedis(path);
		if (data) {
			request._cacheStatus = 'HIT-REDIS';
			return json(data, { status: 200, headers: { [CACHE_STATUS_HEADER]: 'HIT-REDIS' } });
		}
	}

	request._cacheStatus = 'MISS';
};

export const logger: ResponseHandler = (response, request) => {
	console.log(response.body, request.url, 'at', new Date().toLocaleString());
};

/**
 * 排查用：把本次请求实际执行的机房回给客户端。
 * cf-placement 由 Cloudflare 在启用 Placement 后注入到请求头，
 * 直接转发成响应头，省得再去翻 CF-RAY。
 */
export const edgeInfo: ResponseHandler<Response, IRequest, CFArgs> = (res, req) => {
	const colo = (req as any).cf?.colo ?? 'unknown';
	const out = withHeader(res, 'X-Edge-Colo', colo);
	const placement = req.headers.get('cf-placement');
	if (placement) out.headers.set('X-Edge-Placement', placement);
	return out;
};

/**
 * 只写不读：2xx 的 JSON 响应回填 L1，重接口再回填 L2。
 * 写入全部走 waitUntil，不阻塞响应；不再每请求 disconnect Redis。
 */
export const storeCache: ResponseHandler<Response, IRequest, CFArgs> = async (res, req, _env, ctx) => {
	const path = new URL(req.url).pathname.slice(1);
	// 命中任何一层时，handler 都没有真正执行，不需要再回填
	if (req._cacheStatus === 'HIT' || req._cacheStatus === 'HIT-REDIS') return;

	const policy = getCachePolicy(path);
	const redisTtl = policy.redis ?? 0;
	if (policy.edge <= 0 && redisTtl <= 0) return;

	const cache = policy.edge > 0 ? getEdgeCache() : null;

	// 上游失败：优先返回上次成功的副本，避免把 500 直接抛给前端
	if (res.status >= 500) {
		if (!cache) return;
		return withStaleFallback(res, req, cache);
	}

	if (res.status < 200 || res.status >= 300) return;

	const contentType = res.headers.get('content-type') ?? '';
	// 只缓存 JSON：文本、日历、二进制响应不走这条链路
	if (!contentType.includes('application/json')) return;

	// 让客户端也能看到这一轮是缓存未命中
	res.headers.set(CACHE_STATUS_HEADER, 'MISS');

	// 空 data 不写缓存：上游瞬断时解析层会返回 200 + []，
	// 一旦写进 L1/L2/兜底副本，后续轮询（含 iCal action）会在数分钟内持续拿到空日历。
	// 只读一次 body，后面复用文本 / payload，避免多次 clone 流。
	const bodyText = await res.clone().text();
	let payload: CalendarActivityResult;
	try {
		payload = JSON.parse(bodyText) as CalendarActivityResult;
	} catch {
		return;
	}
	if (Array.isArray(payload?.data) && payload.data.length === 0) {
		// 显式 no-store，连 CDN / 浏览器也不留副本
		res.headers.set('Cache-Control', 'no-store');
		return;
	}

	if (cache) {
		const cached = new Response(bodyText, res);
		// s-maxage 只作用于共享缓存（Workers Cache / CDN），浏览器不缓存：
		// 前端本来就有 react-query，刷新时应该回源而不是读到 5 分钟前的副本。
		cached.headers.set('Cache-Control', `public, max-age=0, s-maxage=${policy.edge}`);
		cached.headers.set(CACHE_STATUS_HEADER, 'MISS');
		ctx?.waitUntil(
			cache
				.put(edgeCacheKey(req), cached)
				.catch((error) => console.error('Edge cache put error:', error)),
		);

		// 同时留一份长 TTL 的“上次成功”副本，供上游故障时兜底
		const stale = new Response(bodyText, res);
		stale.headers.set('Cache-Control', `public, max-age=0, s-maxage=${STALE_TTL_SECONDS}`);
		stale.headers.set(CACHE_STATUS_HEADER, 'STALE');
		ctx?.waitUntil(
			cache
				.put(staleCacheKey(req), stale)
				.catch((error) => console.error('Edge cache stale put error:', error)),
		);
	}

	if (redisTtl > 0) {
		ctx?.waitUntil(
			(async () => {
				try {
					await writeRedis(path, payload, redisTtl);
				} catch (error) {
					console.error('Redis set error:', error);
				}
			})(),
		);
	}
};
