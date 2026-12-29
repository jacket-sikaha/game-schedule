/**
 * Workers Caching（官方缓存，位于 Worker 之前）的响应策略辅助函数。
 *
 * 旧实现使用 Cache API（caches.default）手动 match/put；现在改由
 * Wrangler `[cache] enabled = true` + 内层 entrypoint 托管缓存，Worker
 * 只负责：
 * 1. 决定哪些请求走缓存 entrypoint；
 * 2. 给可缓存的 2xx JSON 响应写 Cache-Control / Cloudflare-CDN-Cache-Control。
 *
 * 注意：Workers Caching 命中时不会进入 Worker，因此这里的请求头策略
 * 只在 miss 时执行；CORS 和 X-Edge-Ingress 由外层 gateway 在缓存之后添加。
 */

import { getCacheTtl } from './cache-policy';

export const EDGE_CACHE_CONTROL_HEADER = 'Cloudflare-CDN-Cache-Control';

/** 图片代理：目标 URL 在 query 中，不能像 JSON API 一样丢弃 query。 */
export const IMAGE_CACHE_BYPASS_PATHS = new Set(['/gamekee-img', '/mihoyo-img']);

/** 「上次成功」副本在过期后仍可兜底 24 小时。 */
export const STALE_IF_ERROR_SECONDS = 86_400;

/**
 * 缓存过期后允许先返回旧副本，再在后台刷新。
 * 5 分钟足够覆盖当前偶发 10–40 秒的上游长尾，同时限制正常陈旧窗口。
 */
export const STALE_WHILE_REVALIDATE_SECONDS = 300;

/**
 * 归一化缓存 key：只保留 pathname，丢弃 query string。
 *
 * gateway 通过 ctx.exports 调用缓存 entrypoint 时，把它放进 cf.cacheKey。
 * 这样 `?cb=...` / `?cachebust=...` 不会产生无限缓存条目；host 本身不进入
 * Workers Caching 的 cache key。
 */
export const workerCacheKey = (request: Request): string => {
	const url = new URL(request.url);
	if (IMAGE_CACHE_BYPASS_PATHS.has(url.pathname)) {
		const target = url.searchParams.get('url');
		if (target === null) return url.pathname;
		try {
			const parsedTarget = new URL(target);
			parsedTarget.hash = '';
			return `${url.pathname}?url=${encodeURIComponent(parsedTarget.toString())}`;
		} catch {
			return `${url.pathname}?url=${encodeURIComponent(target)}`;
		}
	}
	return url.pathname;
};

/** 只有策略表里登记、且方法为 GET/HEAD 的请求才走缓存 entrypoint。 */
export const shouldUseWorkerCache = (request: Request): boolean => {
	const method = request.method.toUpperCase();
	if (method !== 'GET' && method !== 'HEAD') return false;
	const { pathname } = new URL(request.url);
	// 图片代理只注册了 GET；HEAD 若进缓存入口会在冷请求时落到 404 并被缓存。
	if (IMAGE_CACHE_BYPASS_PATHS.has(pathname) && method !== 'GET') return false;
	const path = pathname.slice(1);
	return getCacheTtl(path) > 0;
};

/** gateway 出口判定：与 shouldUseWorkerCache 同一条件，导出别名供测试。 */
export const cacheLayerOf = (request: Request): 'ActivityCache' | 'ActivityDirect' =>
	shouldUseWorkerCache(request) ? 'ActivityCache' : 'ActivityDirect';

const disableCaching = (response: Response): Response => {
	// Workers Caching 会对没有 Cache-Control 的 200 响应套用 2 小时启发式缓存，
	// 所以不能只是“不设置”，必须显式 no-store。
	response.headers.set('Cache-Control', 'no-store');
	response.headers.delete(EDGE_CACHE_CONTROL_HEADER);
	return response;
};

/**
 * 给内层路由响应写入缓存策略。
 *
 * - 2xx + JSON + 非空 data：浏览器 max-age=0，边缘按策略表缓存，
 *   并允许在 Worker 返回 5xx / 抛错时用上次成功的副本兜底 24h。
 * - 空 data、非 JSON、解析失败、非 2xx：显式 no-store。
 * - 策略表之外的路径（`ics/*` 等）：完全不改响应头，由路由自己管理。
 */
export const applyWorkerCachePolicy = async (
	response: Response,
	request: Request,
): Promise<Response> => {
	const { pathname } = new URL(request.url);
	// 图片代理已在路由内设置二进制响应头；这里不能按 JSON 策略改写或读取 body。
	if (IMAGE_CACHE_BYPASS_PATHS.has(pathname)) {
		return response.status >= 200 && response.status < 300
			? response
			: disableCaching(response);
	}

	const path = pathname.slice(1);
	const ttl = getCacheTtl(path);
	if (ttl <= 0) return response;

	const method = request.method.toUpperCase();
	if (method !== 'GET' && method !== 'HEAD') return disableCaching(response);

	if (response.status < 200 || response.status >= 300) {
		return disableCaching(response);
	}

	const contentType = response.headers.get('content-type') ?? '';
	// 只缓存 JSON：文本、日历、二进制响应不走这条链路。
	if (!contentType.includes('application/json')) {
		return disableCaching(response);
	}

	// 只读一次 body 判断是否为空；返回给调用方的仍是原始 response。
	let payload: { data?: unknown } | undefined;
	try {
		payload = JSON.parse(await response.clone().text()) as { data?: unknown };
	} catch {
		return disableCaching(response);
	}

	// 空 data 不进入缓存：上游瞬断常被解析层吞成 200 + []，
	// 一旦被 Workers Caching 按启发式/显式 TTL 保存，会持续返回空日历。
	if (Array.isArray(payload?.data) && payload.data.length === 0) {
		return disableCaching(response);
	}

	// 浏览器不缓存（前端已有 react-query）；边缘用更高优先级的
	// Cloudflare-CDN-Cache-Control 单独设置 TTL，并对浏览器隐藏该头。
	// 不要用 s-maxage / must-revalidate / proxy-revalidate：它们会禁用 stale-if-error。
	response.headers.set('Cache-Control', 'public, max-age=0');
	response.headers.set(
		EDGE_CACHE_CONTROL_HEADER,
		`public, max-age=${ttl}, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}, stale-if-error=${STALE_IF_ERROR_SECONDS}`,
	);
	return response;
};

/** 图片响应：浏览器和边缘都允许按 TTL 缓存。 */
export const applyImageCachePolicy = (response: Response, ttl: number): Response => {
	response.headers.set(
		'Cache-Control',
		`public, max-age=${ttl}, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}, stale-if-error=${STALE_IF_ERROR_SECONDS}`,
	);
	response.headers.set(
		EDGE_CACHE_CONTROL_HEADER,
		`public, max-age=${ttl}, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}, stale-if-error=${STALE_IF_ERROR_SECONDS}`,
	);
	return response;
};

/** 复制响应并覆写一个头；用于 gateway 给缓存命中/未命中响应补诊断头。 */
export const withHeader = (response: Response, name: string, value: string): Response => {
	const copy = new Response(response.body, response);
	copy.headers.set(name, value);
	return copy;
};
