/**
 * Workers Cache（Cache API）辅助函数。
 *
 * 只做两件事：把请求归一化成稳定的缓存 key、给缓存响应补一个状态头。
 * 缓存命中时直接返回，handler 不会被调用——这正是 Redis 做不到的。
 */

/** 只保留 origin + pathname：query string 不参与 key，避免 ?cb=xxx 产生无限条目。 */
export const edgeCacheKey = (request: Request): Request => {
	const url = new URL(request.url);
	return new Request(`${url.origin}${url.pathname}`, { method: 'GET' });
};

/** 「上次成功」副本的 key：与正常 key 分开，TTL 更长，只在上游失败时使用。 */
export const staleCacheKey = (request: Request): Request => {
	const url = new URL(request.url);
	return new Request(`${url.origin}/__stale${url.pathname}`, { method: 'GET' });
};

/** 上次成功副本保留 24 小时：足够覆盖上游故障窗口，又不至于长期展示过期活动。 */
export const STALE_TTL_SECONDS = 86_400;

/** 返回当前环境的 Cache API；在 Node/测试环境下可能不存在。 */
export const getEdgeCache = (): Cache | null => {
	try {
		return typeof caches !== 'undefined' && caches.default ? caches.default : null;
	} catch {
		return null;
	}
};

/** 复制响应并覆写一个头；Cache API 返回的 Response 头是不可变的。 */
export const withHeader = (response: Response, name: string, value: string): Response => {
	const copy = new Response(response.body, response);
	copy.headers.set(name, value);
	return copy;
};

/**
 * 上游失败（5xx）时返回上一次成功的结果，而不是把 500 抛给前端。
 * 没有副本时原样返回错误响应。
 */
export const withStaleFallback = async (
	response: Response,
	request: Request,
	cache: Cache,
): Promise<Response> => {
	if (response.status < 500) return response;
	const stale = await cache.match(staleCacheKey(request)).catch(() => undefined);
	return stale ? withHeader(stale, 'Cache-Status', 'STALE') : response;
};
