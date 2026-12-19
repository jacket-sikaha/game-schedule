import { createMcpHandler } from '@modelcontextprotocol/server';
import { buildMcpServer } from './server';

const RATE_LIMIT_ERROR_BODY = JSON.stringify({
	jsonrpc: '2.0',
	id: null,
	error: { code: -32000, message: 'Too many requests, slow down' },
});

const INTERNAL_ERROR_BODY = JSON.stringify({
	jsonrpc: '2.0',
	id: null,
	error: { code: -32603, message: 'Internal error' },
});

/** 提前拒绝时最多排空这么多字节，超过就取消流，避免被限流的客户端用超大请求体拖住 Worker。 */
const MAX_DRAIN_BYTES = 64 * 1024;

/**
 * 提前拒绝（429/500）时请求体还没被读过。直接返回响应会让 workerd 在响应发出后
 * 再去读请求流并抛 "Can't read from request stream after response has been sent"，
 * 本地 dev 下部分请求会因此断开。这里最多排空 64 KiB 请求体再返回，超出的部分直接取消。
 */
const discardRequestBody = async (request: Request): Promise<void> => {
	const body = request.body;
	if (!body) return;
	try {
		const reader = body.getReader();
		let total = 0;
		while (total < MAX_DRAIN_BYTES) {
			const { done, value } = await reader.read();
			if (done) return;
			total += value?.byteLength ?? 0;
		}
		await reader.cancel();
	} catch {
		// 请求体已经不可读或已取消时忽略，不影响错误响应本身
	}
};

const jsonResponse = (status: number, body: string, extraHeaders: Record<string, string> = {}): Response =>
	new Response(body, {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
			...extraHeaders,
		},
	});

/**
 * /mcp 入口：先做按客户端 IP 的入口限流，再交给无状态 Streamable HTTP MCP handler。
 * 所有响应（包括 429/500）都显式 no-store；/mcp 本身也不在 Workers Caching 的 TTL 表里。
 */
export const handleMcpRequest = async (request: Request, env: Env): Promise<Response> => {
	try {
		const limiter = env.MCP_RATE_LIMITER;
		if (limiter) {
			const ip = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
			const { success } = await limiter.limit({ key: `mcp:${ip}` });
			if (!success) {
				await discardRequestBody(request);
				return jsonResponse(429, RATE_LIMIT_ERROR_BODY, { 'Retry-After': '60' });
			}
		}

		const handler = createMcpHandler(() => buildMcpServer(env));
		const response = await handler.fetch(request);
		if (response.headers.get('Cache-Control') === 'no-store') return response;

		const headers = new Headers(response.headers);
		headers.set('Cache-Control', 'no-store');
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[mcp] request failed: ${message}`);
		await discardRequestBody(request);
		return jsonResponse(500, INTERNAL_ERROR_BODY);
	}
};