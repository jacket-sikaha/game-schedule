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
