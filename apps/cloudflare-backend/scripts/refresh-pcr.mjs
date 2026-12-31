/**
 * PCR 快照刷新脚本（GitHub Actions 定时运行）。
 *
 * 数据流：B 站官方动态（uid 353840826）→ 解析成 /pcr 的 data[] → 写入 KV 快照 `pcr:v1:snapshot`。
 * Worker 请求 /pcr 时只读 KV，不直连 B 站；本脚本在 Actions runner 上做匿名 cookie 预热 + 节流，
 * 避开 B 站对机房 IP 的风控（-352）。
 *
 * 增量：旧快照 meta.fetched 缓存了已取过详情的 opus（pubTs / content / cover），命中就不再调 detail，
 * 只给新出现的 opus 补详情；写回时只保留窗口内的缓存。
 */
import fs from 'node:fs';
import {
	mapPcrPosts,
	opusIdToTimestamp,
	PCR_KV_TTL_SECONDS,
	PCR_SNAPSHOT_KEY,
	PCR_WINDOW_DAYS,
} from '../src/pcr/parser.mjs';

const MID = 353840826;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SPACE_URL = `https://space.bilibili.com/${MID}/dynamic`;
const OPUS_FEED_URL = 'https://api.bilibili.com/x/polymer/web-dynamic/v1/opus/feed/space';
const DETAIL_URL = 'https://api.bilibili.com/x/polymer/web-dynamic/v1/detail?timezone_offset=-480&features=itemOpusStyle';

const readNumberEnv = (name, fallback) => {
	const raw = process.env[name];
	if (raw == null || String(raw).trim() === '') return fallback;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : fallback;
};

const windowDays = Math.max(1, Math.floor(readNumberEnv('PCR_WINDOW_DAYS', PCR_WINDOW_DAYS)));
const detailDelayMs = Math.max(0, readNumberEnv('PCR_DETAIL_DELAY_MS', 2600));
const maxPages = Math.max(1, Math.floor(readNumberEnv('PCR_MAX_PAGES', 40)));
const dryRun = /^(1|true|yes)$/i.test(String(process.env.PCR_DRY_RUN ?? '').trim());

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.ICS_CLOUDFLARE_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN;
const apiTokenEnvName = process.env.ICS_CLOUDFLARE_API_TOKEN ? 'ICS_CLOUDFLARE_API_TOKEN' : 'CLOUDFLARE_API_TOKEN';
const namespaceId = process.env.ICS_KV_NAMESPACE_ID;

const requireEnv = (name, value) => {
	if (!value) throw new Error(`Missing required environment variable: ${name}`);
	return value;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const toSec = (value) => {
	if (value == null || value === '') return null;
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : null;
};

const httpsUrl = (value) => {
	if (value == null) return null;
	let s = String(value).trim();
	if (!s) return null;
	if (s.startsWith('//')) s = `https:${s}`;
	return s.replace(/^http:\/\//, 'https://');
};

// ---------------------------------------------------------------- cookie jar + 请求

const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

/** 手动跟跳转，收集每一跳的 Set-Cookie（风控 cookie 在 302/412 响应里下发）。 */
async function rawRequest(url, headers, { timeoutMs = 20_000 } = {}) {
	let current = url;
	for (let hop = 0; hop < 6; hop += 1) {
		const h = { ...headers };
		if (jar.size) h.Cookie = cookieHeader();
		const res = await fetch(current, {
			headers: h,
			redirect: 'manual',
			signal: AbortSignal.timeout(timeoutMs),
		});
		const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
		for (const c of setCookies) {
			const pair = c.split(';')[0];
			const i = pair.indexOf('=');
			if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
		}
		if ([301, 302, 303, 307, 308].includes(res.status)) {
			const location = res.headers.get('location');
			await res.arrayBuffer().catch(() => {});
			if (!location) return { status: res.status, text: '' };
			current = new URL(location, current).toString();
			continue;
		}
		return { status: res.status, text: await res.text() };
	}
	throw new Error('too many redirects');
}

const htmlHeaders = {
	'User-Agent': UA,
	Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
	'Accept-Language': 'zh-CN,zh;q=0.9',
};

const apiHeaders = (referer) => ({
	'User-Agent': UA,
	Accept: 'application/json, text/plain, */*',
	'Accept-Language': 'zh-CN,zh;q=0.9',
	Referer: referer || SPACE_URL,
	Origin: 'https://space.bilibili.com',
});

/** 匿名预热：访问首页与动态页，拿 buvid3 / b_nut / X-BILI-SEC-TOKEN 等风控 cookie。412 也照收 cookie，不抛错。 */
async function warmup(tag) {
	const startedAt = Date.now();
	let www = 0;
	let space = 0;
	try {
		www = (await rawRequest('https://www.bilibili.com/', htmlHeaders)).status;
	} catch {
		www = 0;
	}
	await sleep(900);
	try {
		space = (await rawRequest(SPACE_URL, htmlHeaders)).status;
	} catch {
		space = 0;
	}
	await sleep(900);
	console.log(
		JSON.stringify({ event: 'pcr_warmup', tag, www, space, cookies: [...jar.keys()], ms: Date.now() - startedAt }),
	);
}

/**
 * 调 B 站 JSON 接口：200 + code 0 + validate 通过才算成功。
 * 失败 sleep(2500 * attempt) 后重新 warmup 再试，最多 2 次重试（共 3 次）。
 */
async function apiCall(name, url, { referer, validate, tries = 3 } = {}) {
	let last = { status: 0, code: null, message: 'no attempt' };
	for (let attempt = 1; attempt <= tries; attempt += 1) {
		if (attempt > 1) await warmup(`${name}#retry${attempt}`);
		const startedAt = Date.now();
		let r;
		try {
			r = await rawRequest(url, apiHeaders(referer), { timeoutMs: 25_000 });
		} catch (error) {
			last = { status: 0, code: null, message: String(error?.message || error), ms: Date.now() - startedAt };
			console.log(JSON.stringify({ event: 'pcr_api_error', name, attempt, ...last }));
			if (attempt < tries) await sleep(2500 * attempt);
			continue;
		}
		let json = null;
		try {
			json = JSON.parse(r.text);
		} catch {
			// 412 / 风控页通常是 HTML，json 保持 null
		}
		const ok = r.status === 200 && json && json.code === 0 && (!validate || validate(json));
		last = { status: r.status, code: json?.code ?? null, message: json?.message ?? null, ms: Date.now() - startedAt };
		if (ok) return { ok: true, json, attempts: attempt };
		console.log(JSON.stringify({ event: 'pcr_api_retry', name, attempt, ...last }));
		if (attempt < tries) await sleep(2500 * attempt);
	}
	return { ok: false, ...last, attempts: tries };
}

const fetchOpusPage = (page, offset) => {
	const url = `${OPUS_FEED_URL}?host_mid=${MID}&page=${page}&offset=${encodeURIComponent(offset)}&type=all`;
	return apiCall(`opus-feed-p${page}`, url, {
		referer: SPACE_URL,
		validate: (json) => Array.isArray(json?.data?.items),
	});
};

/** 列表里的 pub_time 恒为空串，真实发布时间只在 detail 的 modules.module_author.pub_ts。 */
const fetchOpusDetail = async (opusId, listItem) => {
	const res = await apiCall(`detail-${opusId}`, `${DETAIL_URL}&id=${opusId}`, {
		referer: `https://www.bilibili.com/opus/${opusId}`,
		validate: (json) => !!json?.data?.item,
	});
	if (!res.ok) {
		return { ok: false, status: res.status ?? null, code: res.code ?? null, message: res.message || 'detail request failed' };
	}
	const item = res.json.data.item;
	const pubTs = toSec(item?.modules?.module_author?.pub_ts);
	if (!pubTs) {
		return { ok: false, status: res.status ?? null, code: res.code ?? null, message: 'detail missing modules.module_author.pub_ts' };
	}
	const dynamic = item?.modules?.module_dynamic;
	const opus = dynamic?.major?.opus;
	const text = opus?.summary?.text || dynamic?.desc?.text || '';
	const cover = httpsUrl(opus?.pics?.[0]?.url) || listItem?.cover || null;
	const content = String(text || listItem?.content || '');
	return { ok: true, record: { pubTs, content, cover } };
};

// ---------------------------------------------------------------- Cloudflare KV (REST)

const kvValueUrl = (key) =>
	`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/storage/kv/namespaces/${encodeURIComponent(namespaceId)}/values/${encodeURIComponent(key)}`;

const readKv = async (key) => {
	const response = await fetch(kvValueUrl(key), {
		headers: { Authorization: `Bearer ${apiToken}` },
		signal: AbortSignal.timeout(30_000),
	});
	const text = await response.text();
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`KV read for ${key} failed: ${response.status} ${text.slice(0, 300)}`);
	return text;
};

const writeKv = async (key, value) => {
	const url = new URL(kvValueUrl(key));
	url.searchParams.set('expiration_ttl', String(PCR_KV_TTL_SECONDS));
	const response = await fetch(url, {
		method: 'PUT',
		headers: {
			Authorization: `Bearer ${apiToken}`,
			'Content-Type': 'text/plain; charset=utf-8',
		},
		body: value,
		signal: AbortSignal.timeout(60_000),
	});
	const result = await response.json().catch(() => null);
	if (!response.ok || result?.success === false) {
		const errors = result?.errors?.map((item) => item.message).join('; ');
		throw new Error(`KV write for ${key} failed: ${response.status}${errors ? ` (${errors})` : ''}`);
	}
};

// ---------------------------------------------------------------- summary

const countBy = (list, key) =>
	list.reduce((acc, item) => {
		const k = item?.[key] ?? 'unknown';
		acc[k] = (acc[k] || 0) + 1;
		return acc;
	}, {});

const appendStepSummary = (summary) => {
	const target = process.env.GITHUB_STEP_SUMMARY;
	if (!target) return;
	const lines = [
		'## PCR 快照刷新（B 站官方动态）',
		'',
		`- 结果：${summary.ok ? '成功' : '失败'}${summary.dryRun ? '（dry-run，未写 KV）' : summary.written ? '，已写入 KV' : '，未写入 KV'}`,
		`- 生成时间：${summary.generatedAt}；窗口：${summary.windowDays} 天`,
		`- 列表：${summary.pages} 页 / ${summary.listed} 条；窗口内帖子 ${summary.posts} 条（复用缓存 ${summary.reused}，详情新抓 ${summary.detailsFetched}，失败 ${summary.detailsFailed}）`,
		`- 输出：${summary.items} 行`,
		`- 类别：${JSON.stringify(summary.categories)}`,
		`- 精度：${JSON.stringify(summary.precision)}`,
	];
	if (summary.errors.length) {
		lines.push('', '### 错误', '', ...summary.errors.map((e) => `- \`${JSON.stringify(e)}\``));
	}
	lines.push('');
	try {
		fs.appendFileSync(target, lines.join('\n'));
	} catch (error) {
		console.warn(`Failed to append GITHUB_STEP_SUMMARY: ${error instanceof Error ? error.message : String(error)}`);
	}
};

// ---------------------------------------------------------------- main

const main = async () => {
	if (!dryRun) {
		requireEnv('CLOUDFLARE_ACCOUNT_ID', accountId);
		requireEnv(apiTokenEnvName, apiToken);
		requireEnv('ICS_KV_NAMESPACE_ID', namespaceId);
	}

	const nowSec = Math.floor(Date.now() / 1000);
	const since = nowSec - windowDays * 86400;
	const errors = [];

	// 1) 读旧快照，拿 meta.fetched 做增量
	let previous = null;
	if (accountId && apiToken && namespaceId) {
		const raw = await readKv(PCR_SNAPSHOT_KEY);
		if (raw) {
			try {
				previous = JSON.parse(raw);
			} catch {
				console.warn(JSON.stringify({ event: 'pcr_snapshot_unparsable', key: PCR_SNAPSHOT_KEY }));
			}
		}
	}
	const prevFetched = previous?.meta?.fetched && typeof previous.meta.fetched === 'object' ? previous.meta.fetched : {};

	// 2) 翻列表（opus/feed/space）：!has_more、offset 不变、超过 PCR_MAX_PAGES、或本页最后一条已出窗口 → 停
	const listed = new Map();
	let pages = 0;
	let offset = '';
	await warmup('initial');
	for (let page = 1; page <= maxPages; page += 1) {
		if (page > 1) await sleep(detailDelayMs);
		const res = await fetchOpusPage(page, offset);
		if (!res.ok) {
			errors.push({ stage: 'list', page, status: res.status ?? null, code: res.code ?? null, message: res.message ?? null });
			break;
		}
		pages += 1;
		const data = res.json.data || {};
		const items = Array.isArray(data.items) ? data.items : [];
		for (const it of items) {
			const opusId = String(it?.opus_id ?? '');
			if (!/^\d+$/.test(opusId) || listed.has(opusId)) continue;
			listed.set(opusId, { content: String(it?.content ?? ''), cover: httpsUrl(it?.cover?.url) });
		}
		const nextOffset = data.offset != null ? String(data.offset) : '';
		const lastItem = items[items.length - 1];
		const lastTs = lastItem && /^\d+$/.test(String(lastItem.opus_id)) ? opusIdToTimestamp(String(lastItem.opus_id)) : NaN;
		const reachedWindow = items.length > 0 && Number.isFinite(lastTs) && lastTs < since;
		if (!data.has_more || !nextOffset || nextOffset === offset || reachedWindow) break;
		offset = nextOffset;
	}

	// 3) 窗口内帖子：旧快照 meta.fetched 命中就直接复用，只有新 opus 才调 detail（节流 >= PCR_DETAIL_DELAY_MS）
	const fetched = {};
	for (const [opusId, entry] of Object.entries(prevFetched)) {
		if (!/^\d+$/.test(opusId) || !entry || typeof entry !== 'object') continue;
		const pubTs = Number(entry.pubTs);
		if (!Number.isFinite(pubTs) || pubTs < since) continue;
		if (typeof entry.content !== 'string' || entry.content.length === 0) continue;
		fetched[opusId] = { pubTs, content: entry.content, cover: entry.cover ?? null };
	}

	const posts = [];
	let reused = 0;
	let detailsFetched = 0;
	let detailsFailed = 0;
	let lastDetailAt = 0;

	for (const [opusId, listItem] of listed) {
		const derivedTs = opusIdToTimestamp(opusId);
		if (!Number.isFinite(derivedTs) || derivedTs < since) continue;

		let record = fetched[opusId] ?? null;
		if (record) {
			reused += 1;
		} else {
			if (lastDetailAt > 0) {
				const wait = detailDelayMs - (Date.now() - lastDetailAt);
				if (wait > 0) await sleep(wait);
			}
			const detail = await fetchOpusDetail(opusId, listItem);
			lastDetailAt = Date.now();
			if (!detail.ok) {
				detailsFailed += 1;
				errors.push({
					stage: 'detail',
					opusId,
					status: detail.status ?? null,
					code: detail.code ?? null,
					message: detail.message ?? null,
				});
				continue;
			}
			detailsFetched += 1;
			record = detail.record;
			fetched[opusId] = record;
		}
		if (record.pubTs < since) continue;
		posts.push({ opusId, content: record.content, pubTs: record.pubTs, ...(record.cover ? { banner: record.cover } : {}) });
	}

	// 4) 解析成 /pcr 的 data[]
	const items = mapPcrPosts(posts, { now: nowSec, windowDays });
	const categories = countBy(items, 'category');
	const precision = countBy(items, 'precision');

	const generatedAt = new Date().toISOString();
	const snapshot = {
		generatedAt,
		windowDays,
		items,
		meta: { fetched, pages, detailsFetched, detailsFailed, errors, categories, precision },
	};

	// 5) 写 KV：空 items 不覆盖旧快照；有 errors 但 items 非空照常写，退出码标红
	let written = false;
	if (items.length === 0) {
		process.exitCode = 1;
	} else if (!dryRun) {
		await writeKv(PCR_SNAPSHOT_KEY, JSON.stringify(snapshot));
		written = true;
	}
	if (errors.length > 0) process.exitCode = 1;

	const summary = {
		event: 'pcr_refresh_summary',
		ok: items.length > 0 && errors.length === 0,
		dryRun,
		written,
		generatedAt,
		windowDays,
		pages,
		listed: listed.size,
		posts: posts.length,
		reused,
		detailsFetched,
		detailsFailed,
		items: items.length,
		categories,
		precision,
		errors,
	};
	console.log(JSON.stringify(summary, null, 2));
	appendStepSummary(summary);
};

main().catch((error) => {
	console.error(error instanceof Error ? error.stack ?? error.message : error);
	process.exitCode = 1;
});
