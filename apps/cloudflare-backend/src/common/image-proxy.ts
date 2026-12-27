import { StatusError } from 'itty-router';
import { applyImageCachePolicy } from './edge-cache';
import { fetchUpstream } from './http';

export interface ImageProxyFallback {
	/** 根据已通过白名单校验的原图 URL 生成固定回退服务地址。 */
	createUrl: (target: URL) => URL;
	timeoutMs?: number;
}

export interface ImageProxyOptions {
	/** 精确域名白名单，避免把 Worker 变成开放代理。 */
	allowedHosts: ReadonlySet<string>;
	/** 错误信息里的来源名称，例如 Gamekee / miHoYo。 */
	label: string;
	cacheTtlSeconds: number;
	timeoutMs?: number;
	/** 上游有防盗链要求时才传。 */
	referer?: string;
	/** 直连超时、网络错误或 5xx 时使用的固定回退服务。 */
	fallback?: ImageProxyFallback;
	/** Prefer the configured fallback first when the direct origin is known to be slow. */
	preferFallback?: boolean;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_FALLBACK_TIMEOUT_MS = 10_000;
const IMAGE_ACCEPT =
	'image/avif,image/webp,image/apng,image/*,*/*;q=0.8';
const SAFE_IMAGE_TYPES = new Set([
	'image/apng',
	'image/avif',
	'image/gif',
	'image/jpeg',
	'image/png',
	'image/webp',
]);

type ImageProxyRequest = {
	query?: Record<string, string | string[] | undefined>;
};

const cancelBody = async (response: Response): Promise<void> => {
	try {
		await response.body?.cancel();
	} catch {
		// 上游响应已经关闭时，取消失败不影响当前错误返回。
	}
};

const isTimeoutError = (error: unknown): boolean =>
	typeof error === 'object' &&
	error !== null &&
	'name' in error &&
	(error as { name?: unknown }).name === 'TimeoutError';

const toUpstreamError = (
	error: unknown,
	label: string,
	stage: 'upstream' | 'fallback',
): StatusError =>
	new StatusError(
		502,
		`${label} image ${stage} ${isTimeoutError(error) ? 'timed out' : 'failed'}`,
	);

/**
 * 读取首个非空块后再把流拼回去，避免空图片被当成成功响应缓存一天。
 * 这里只保留一个块，不会把整张大图复制进内存。
 */
const readNonEmptyBody = async (
	response: Response,
	label: string,
): Promise<ReadableStream<Uint8Array>> => {
	const body = response.body;
	if (!body) {
		throw new StatusError(502, `${label} image upstream returned an empty body`);
	}

	const reader = body.getReader();
	let firstChunk: Uint8Array | undefined;
	try {
		while (!firstChunk) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value?.byteLength) firstChunk = value;
		}
	} catch {
		await reader.cancel().catch(() => undefined);
		throw new StatusError(502, `${label} image upstream body failed`);
	}

	if (!firstChunk) {
		await reader.cancel().catch(() => undefined);
		throw new StatusError(502, `${label} image upstream returned an empty body`);
	}

	const initialChunk = firstChunk;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(initialChunk);
		},
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					controller.close();
					return;
				}
				if (value) controller.enqueue(value);
			} catch (error) {
				controller.error(error);
			}
		},
		async cancel(reason) {
			await reader.cancel(reason).catch(() => undefined);
		},
	});
};

const fetchImage = (
	url: URL,
	headers: HeadersInit,
	timeoutMs: number,
): Promise<Response> =>
	fetchUpstream(url, {
		headers,
		redirect: 'manual',
		signal: AbortSignal.timeout(timeoutMs),
	});

export const createImageProxyHandler =
	(options: ImageProxyOptions) =>
	async (request: ImageProxyRequest): Promise<Response> => {
		try {
			const rawUrl = Array.isArray(request.query?.url)
				? request.query.url[0]
				: request.query?.url;
			let target: URL;
			try {
				target = new URL(rawUrl ?? '');
			} catch {
				throw new StatusError(400, `${options.label} image url is invalid`);
			}

			if (!options.allowedHosts.has(target.hostname)) {
				throw new StatusError(403, `${options.label} image host is not allowed`);
			}
			if (target.protocol !== 'https:') {
				throw new StatusError(403, `${options.label} image must use HTTPS`);
			}
			if (target.username || target.password) {
				throw new StatusError(403, `${options.label} image must not include credentials`);
			}
			if (target.port) {
				throw new StatusError(403, `${options.label} image must use the default HTTPS port`);
			}

			const directHeaders: Record<string, string> = {
				Accept: IMAGE_ACCEPT,
				'Accept-Encoding': 'identity',
			};
			if (options.referer) directHeaders.Referer = options.referer;

			let upstream: Response | undefined;
			const fetchDirect = async () => {
				try {
					upstream = await fetchImage(
						target,
						directHeaders,
						options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
					);
					if (upstream.status >= 500 && options.fallback) {
						await cancelBody(upstream);
						upstream = undefined;
					}
				} catch (error) {
					if (!options.fallback) {
						throw toUpstreamError(error, options.label, 'upstream');
					}
				}
			};
			const fetchFallback = async () => {
				const fallback = options.fallback;
				if (!fallback) return;
				try {
					upstream = await fetchImage(
						fallback.createUrl(target),
						{ Accept: IMAGE_ACCEPT, 'Accept-Encoding': 'identity' },
						fallback.timeoutMs ?? DEFAULT_FALLBACK_TIMEOUT_MS,
					);
					if (
						upstream.status >= 500 ||
						(options.preferFallback && upstream.status !== 200)
					) {
						await cancelBody(upstream);
						upstream = undefined;
					}
				} catch (error) {
					if (!options.preferFallback) {
						throw toUpstreamError(error, options.label, 'fallback');
					}
				}
			};

			if (options.preferFallback && options.fallback) {
				await fetchFallback();
				if (!upstream) await fetchDirect();
			} else {
				await fetchDirect();
				if (!upstream && options.fallback) await fetchFallback();
			}

			if (!upstream) {
				throw new StatusError(502, `${options.label} image upstream failed`);
			}

			if (upstream.status !== 200) {
				await cancelBody(upstream);
				throw new StatusError(
					502,
					`${options.label} image upstream returned ${upstream.status}`,
				);
			}

			const contentType =
				upstream.headers.get('content-type') ?? 'application/octet-stream';
			const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
			if (!SAFE_IMAGE_TYPES.has(mediaType)) {
				await cancelBody(upstream);
				throw new StatusError(
					502,
					`${options.label} image upstream returned a non-image or unsupported image response`,
				);
			}
			const body = await readNonEmptyBody(upstream, options.label);

			return applyImageCachePolicy(
				new Response(body, {
					status: 200,
					headers: {
						'Content-Type': mediaType,
						'X-Content-Type-Options': 'nosniff',
					},
				}),
				options.cacheTtlSeconds,
			);
		} catch (error: any) {
			const status = typeof error?.status === 'number' ? error.status : 500;
			const message =
				error?.name === 'TimeoutError'
					? `${options.label} image upstream timed out`
					: (error?.message ?? `${options.label} image proxy failed`);
			throw new StatusError(status, message);
		}
	};
