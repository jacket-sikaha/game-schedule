import {
	buildGameCalendar,
	ICS_GAME_KEYS,
	ICS_KV_TTL_SECONDS,
	ICS_NAMESPACE,
} from '../src/ical/generator.mjs';

const backendUrl = (process.env.ICS_BACKEND_URL || 'https://gebc.lee-sikaha.cloudns.ch').replace(
	/\/+$/,
	'',
);
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.ICS_CLOUDFLARE_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN;
const apiTokenEnvName = process.env.ICS_CLOUDFLARE_API_TOKEN
	? 'ICS_CLOUDFLARE_API_TOKEN'
	: 'CLOUDFLARE_API_TOKEN';
const namespaceId = process.env.ICS_KV_NAMESPACE_ID;
const requestedConcurrency = Number(process.env.ICS_REFRESH_CONCURRENCY || 2);
const concurrency = Number.isFinite(requestedConcurrency)
	? Math.max(1, Math.floor(requestedConcurrency))
	: 2;
const upstreamTimeoutMs = Number(process.env.ICS_UPSTREAM_TIMEOUT_MS || 45_000);
const upstreamRetries = Number(process.env.ICS_UPSTREAM_RETRIES || 2);
const retryBaseMs = Number(process.env.ICS_RETRY_BASE_MS || 3_000);

const requireEnv = (name, value) => {
	if (!value) throw new Error(`Missing required environment variable: ${name}`);
	return value;
};

/**
 * @param {string} gameKey
 * @param {(payload: unknown) => boolean} [validate] 返回 false 视为可重试失败（例如零事件）
 */
const fetchJson = async (gameKey, validate) => {
	const url = `${backendUrl}/${encodeURIComponent(gameKey)}`;
	const attempts = Math.max(1, Math.floor(upstreamRetries) + 1);
	let lastError;

	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			const response = await fetch(url, {
				headers: { Accept: 'application/json' },
				signal: AbortSignal.timeout(upstreamTimeoutMs),
			});
			if (!response.ok) {
				const contentType = response.headers.get('content-type') ?? 'unknown';
				const retryAfter = response.headers.get('retry-after');
				const body = (await response.text().catch(() => ''))
					.replace(/\s+/g, ' ')
					.trim()
					.slice(0, 800);
				const details = [
					`GET ${url} failed: ${response.status}`,
					`content-type=${contentType}`,
					retryAfter ? `retry-after=${retryAfter}` : '',
					body ? `body=${body}` : '',
				]
					.filter(Boolean)
					.join(' | ');
				const error = new Error(details);
				error.status = response.status;
				error.attempts = attempt;
				error.retryable = response.status === 429 || response.status >= 500;
				throw error;
			}
			const payload = await response.json();
			if (validate && !validate(payload)) {
				// 零事件多半是上游瞬断被解析成 []，按可重试处理，
				// 避免一次抖动就让整次 action 失败。
				const error = new Error('Generated calendar contains zero events');
				error.retryable = true;
				throw error;
			}
			return { payload, attempts: attempt };
		} catch (error) {
			lastError = error;
			if (error && typeof error === 'object') error.attempts = attempt;
			const retryable =
				error?.retryable === true ||
				error?.name === 'TimeoutError' ||
				error?.name === 'AbortError';
			if (attempt >= attempts || !retryable) throw error;
			const retryDelayMs = Math.min(retryBaseMs * 2 ** (attempt - 1), 15_000);
			await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
		}
	}

	throw lastError;
};

const writeKv = async (key, value) => {
	const url = new URL(
		`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/storage/kv/namespaces/${encodeURIComponent(namespaceId)}/values/${encodeURIComponent(key)}`,
	);
	url.searchParams.set('expiration_ttl', String(ICS_KV_TTL_SECONDS));

	const response = await fetch(url, {
		method: 'PUT',
		headers: {
			Authorization: `Bearer ${apiToken}`,
			'Content-Type': 'text/plain; charset=utf-8',
		},
		body: value,
		signal: AbortSignal.timeout(30_000),
	});
	const result = await response.json().catch(() => null);
	if (!response.ok || result?.success === false) {
		const errors = result?.errors?.map((item) => item.message).join('; ');
		throw new Error(`KV write for ${key} failed: ${response.status}${errors ? ` (${errors})` : ''}`);
	}
};

const mapWithConcurrency = async (items, limit, mapper) => {
	const results = new Array(items.length);
	let nextIndex = 0;

	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (nextIndex < items.length) {
				const index = nextIndex;
				nextIndex += 1;
				results[index] = await mapper(items[index]);
			}
		}),
	);

	return results;
};

const main = async () => {
	requireEnv('CLOUDFLARE_ACCOUNT_ID', accountId);
	requireEnv(apiTokenEnvName, apiToken);
	requireEnv('ICS_KV_NAMESPACE_ID', namespaceId);

	const results = await mapWithConcurrency(ICS_GAME_KEYS, concurrency, async (gameKey) => {
		let attempts = 0;
		let built;
		try {
			const fetched = await fetchJson(gameKey, (payload) => {
				built = buildGameCalendar(gameKey, payload);
				return built.eventCount > 0;
			});
			attempts = fetched.attempts;
			if (!built) {
				throw new Error('Generated calendar contains zero events');
			}

			const key = `${ICS_NAMESPACE}:${gameKey}`;
			await writeKv(key, built.text);
			return {
				game: gameKey,
				ok: true,
				attempts,
				events: built.eventCount,
				skipped: built.skipped,
				bytes: new TextEncoder().encode(built.text).length,
			};
		} catch (error) {
			return {
				game: gameKey,
				ok: false,
				attempts: error?.attempts ?? attempts,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});

	console.log(JSON.stringify({ event: 'ics_refresh_summary', results }, null, 2));
	if (results.some((result) => !result.ok)) {
		process.exitCode = 1;
	}
};

main().catch((error) => {
	console.error(error instanceof Error ? error.stack ?? error.message : error);
	process.exitCode = 1;
});
