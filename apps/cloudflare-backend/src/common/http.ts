import { StatusError } from 'itty-router';

const describeUrl = (url: string) => {
	try {
		const parsed = new URL(url);
		return `${parsed.host}${parsed.pathname}`;
	} catch {
		return url;
	}
};

/**
 *
 * 服务端到服务端默认不保证带压缩，需要显式要求。
 * 实测（跨境）：endfield 97.8KB→10.7KB、ba-jp 146.8KB→15.6KB、
 * nikke 74.2KB→13.4KB、genshin 29KB→4.4KB、zzz 26.6KB→3.8KB。
 * 运行时读到的是解压后的明文，正文解析不受影响。
 */
export const fetchUpstream = (url: string | URL, init?: RequestInit): Promise<Response> => {
	const headers = new Headers(init?.headers);
	if (!headers.has('Accept-Encoding')) headers.set('Accept-Encoding', 'br, gzip');
	return fetch(url, { ...init, headers });
};

/**
 * 拉取并解析 JSON，非 2xx 时抛出带响应体摘要的错误。
 *
 * 上游（尤其是米哈游）在 502/522/524 时会返回 Cloudflare 的纯文本错误页，
 * 直接 .json() 只会得到 "Unexpected token 'e'..."，把真实状态码掩盖掉。
 *
 * 注意：用 `ok === false` 而不是 `!ok`，这样测试里没有 ok 字段的 mock 仍然按成功处理。
 */
export const fetchJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
	const response = await fetchUpstream(url, init);

	if (response.ok === false) {
		const body = (await response.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 300);
		throw new StatusError(500, `Upstream ${response.status} (${describeUrl(url)})${body ? ` | body=${body}` : ''}`);
	}

	return (await response.json()) as T;
};
