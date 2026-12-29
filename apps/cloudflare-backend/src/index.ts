import { WorkerEntrypoint } from 'cloudflare:workers';
import { RouterType } from 'itty-router';
import { router } from './router';
import { corsify, preflight } from './common/cors';
import { shouldUseWorkerCache, withHeader, workerCacheKey } from './common';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone'; // dependent on utc plugin
import customParseFormat from 'dayjs/plugin/customParseFormat'; // ES 2015

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);
dayjs.tz.setDefault('Asia/Shanghai');

export interface Env2 extends Env {
	router?: RouterType;
}

console.log('game-events-calendar-backend is running...');

const decorateResponse = (response: Response, request: Request): Response => {
	// 先补 CORS（按当前请求 Origin 计算），再补诊断头；这两者都在缓存之后，
	// 不会写进 Workers Caching 的共享响应里。
	const corsResponse = corsify(response, request);
	const ingress =
		(request as Request & { cf?: { colo?: string } }).cf?.colo ?? 'unknown';
	const withIngress = withHeader(corsResponse, 'X-Edge-Ingress', ingress);
	// 缓存出口标注：让外部验证能区分这条请求经 gateway 转发到哪个出口。
	// 只标注出口类型，不带任何内部值，可安全对公网暴露。
	const cacheLayer = shouldUseWorkerCache(request) ? 'ActivityCache' : 'ActivityDirect';
	return withHeader(withIngress, 'X-Cache-Layer', cacheLayer);
};

/**
 * 缓存内层 entrypoint：Wrangler 对它开启 Workers Caching。
 * 命中时这个类的 fetch 不会执行，由平台直接返回缓存响应。
 */
export class ActivityCache extends WorkerEntrypoint<Env> {
	async fetch(request: Request): Promise<Response> {
		return router.fetch(request, this.env, this.ctx);
	}
}

/**
 * 非缓存 entrypoint：/ics/*、POST、未知路由等从 gateway 直接走这里，
 * 不经过 lower/upper tier cache lookup。
 */
export class ActivityDirect extends WorkerEntrypoint<Env> {
	async fetch(request: Request): Promise<Response> {
		return router.fetch(request, this.env, this.ctx);
	}
}

/**
 * 未缓存的 gateway（wrangler `[exports.default.cache] enabled = false`）。
 * 负责：
 * - OPTIONS 预检；
 * - 给可缓存 GET/HEAD 设置归一化 cacheKey 并调用 ActivityCache；
 * - 其它请求直接走 ActivityDirect；
 * - 在缓存响应之后统一加 CORS / X-Edge-Ingress。
 */
export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const preflightResponse = preflight(request);
		if (preflightResponse) return decorateResponse(preflightResponse, request);

		let response: Response;
		if (shouldUseWorkerCache(request)) {
			response = await ctx.exports.ActivityCache.fetch(request, {
				cf: { cacheKey: workerCacheKey(request) },
			});
		} else {
			response = await ctx.exports.ActivityDirect.fetch(request);
		}

		return decorateResponse(response, request);
	},
} satisfies ExportedHandler<Env>;
