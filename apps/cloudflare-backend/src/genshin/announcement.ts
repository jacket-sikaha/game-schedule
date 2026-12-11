import { fetchJson } from '@/common/http';

/**
 * 原神公告列表（A）与公告正文（B）。
 *
 * A 提供事件集合、类型和兜底时间；B 只用来校准 `start_time` / `end_time`。
 * B 失败时不能影响日历生成，必须原样回退 A。
 */

const CONTENT_TIMEOUT_MS = 8_000;
const CONTENT_RETRY_DELAY_MS = 250;
const LIST_TIMEOUT_MS = 8_000;
const MAX_DAY_DELTA = 14;
const DAY_MS = 86_400_000;

export interface GenshinAnnRow {
	ann_id: number;
	title: string;
	subtitle?: string;
	start_time: string;
	end_time?: string;
	content?: string;
	time_source?: 'list' | 'content';
	[key: string]: unknown;
}

export interface GenshinAnnGroup {
	type_id: number;
	type_label: string;
	list: GenshinAnnRow[];
}

interface GenshinAnnListResponse {
	retcode: number;
	message?: string;
	data?: {
		list?: GenshinAnnGroup[];
	};
}

interface GenshinAnnContentRow {
	ann_id: number;
	content?: string;
}

interface GenshinAnnContentResponse {
	retcode: number;
	message?: string;
	data?: {
		list?: GenshinAnnContentRow[];
	};
}

export interface GenshinEnrichmentStats {
	total: number;
	overridden: number;
	rejected: number;
	missingContent: number;
}

/**
 * 正文（B）是可选校准层，不同调用方对它的耐心不一样：
 * - iCal 走 cron，可以用默认的 8s + 1 次重试；
 * - 用户直连的 /genshin 必须短，否则 B 挂起会把响应拖到十几秒。
 */
export interface GenshinPayloadOptions {
	/** 正文请求的单次超时，默认 8000ms。 */
	contentTimeoutMs?: number;
	/** 正文请求的重试次数，默认 1（即最多 2 次请求）。 */
	contentRetries?: number;
	/** 列表请求的超时，默认 8000ms。 */
	listTimeoutMs?: number;
}

interface ParsedStamp {
	text: string;
	ms: number;
}

const DATE_PATTERN = /(20\d{2})[\/-](\d{1,2})[\/-](\d{1,2})\s+(\d{1,2}):(\d{2})/g;
const TIME_LABEL_PATTERN = /(整体活动时间|活动时间|活动期间|祈愿时间|赛季时间|获取奖励时限)/g;

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

const decodeEntitiesOnce = (value: string): string =>
	value
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&');

/**
 * 正文里常见的是实体转义后的 `<t class="t_lc">`；有的上游会再转义一层，
 * 所以最多解两遍。解完再去标签，避免把时间数字当成 HTML 属性。
 */
const toPlainText = (html: string): string =>
	decodeEntitiesOnce(decodeEntitiesOnce(String(html ?? '')))
		.replace(/<[^>]*>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const toStamp = (match: RegExpMatchArray): ParsedStamp | null => {
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
		return null;
	}
	const ms = Date.UTC(year, month - 1, day, hour, minute);
	return {
		text: `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:00`,
		ms,
	};
};

/**
 * 从一条公告正文里提取活动时间窗。
 *
 * 规则：
 * - 只认“活动时间 / 祈愿时间 / 整体活动时间 / 赛季时间 / 获取奖励时限”等标签；
 * - 标签后必须恰好两个带时分的时间戳；
 * - 同一正文出现多个不同时间窗时视为歧义，直接返回 null（覆盖版本公告里的子活动）。
 */
export const extractActivityWindow = (html: string): { start: string; end: string } | null => {
	const text = toPlainText(html);
	if (!text) return null;

	const labels = [...text.matchAll(TIME_LABEL_PATTERN)];
	const windows: ParsedStamp[][] = [];

	for (let index = 0; index < labels.length; index += 1) {
		const label = labels[index];
		const startIndex = (label.index ?? 0) + label[0].length;
		const endIndex =
			index + 1 < labels.length
				? (labels[index + 1].index ?? text.length)
				: Math.min(text.length, startIndex + 300);
		const segment = text.slice(startIndex, endIndex);
		const stamps = [...segment.matchAll(DATE_PATTERN)]
			.map(toStamp)
			.filter((stamp): stamp is ParsedStamp => stamp !== null);

		if (stamps.length !== 2) continue;
		if (stamps[0].ms >= stamps[1].ms) continue;
		windows.push(stamps);
	}

	if (windows.length === 0) return null;
	const uniqueStarts = new Set(windows.map((window) => window[0].text));
	if (uniqueStarts.size > 1) return null;

	return {
		start: windows[0][0].text,
		end: windows[0][1].text,
	};
};

const dayOf = (value: string): number | null => {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
	if (!match) return null;
	return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
};

/**
 * 把 B 的时间窗合并回 A 的行。
 *
 * 守卫：解析出的开始时间与 A 的开始时间相差超过 14 天时拒绝覆盖，
 * 避免把版本公告/子活动的时间误套到整条公告上。
 */
export const enrichGenshinActivities = (
	rows: GenshinAnnRow[],
	contentRows: GenshinAnnContentRow[],
	options: { maxDayDelta?: number } = {},
): { rows: GenshinAnnRow[]; stats: GenshinEnrichmentStats } => {
	const maxDayDelta = options.maxDayDelta ?? MAX_DAY_DELTA;
	const contentById = new Map<number, string>();
	for (const row of contentRows) {
		if (typeof row.content === 'string' && row.content) {
			contentById.set(row.ann_id, row.content);
		}
	}

	const stats: GenshinEnrichmentStats = {
		total: rows.length,
		overridden: 0,
		rejected: 0,
		missingContent: 0,
	};

	const enriched = rows.map((row) => {
		const content = contentById.get(row.ann_id);
		if (!content) {
			stats.missingContent += 1;
			return { ...row, time_source: 'list' as const };
		}

		const window = extractActivityWindow(content);
		if (!window) {
			stats.rejected += 1;
			return { ...row, time_source: 'list' as const };
		}

		const aStartDay = dayOf(row.start_time);
		const bStartDay = dayOf(window.start);
		if (aStartDay === null || bStartDay === null) {
			stats.rejected += 1;
			return { ...row, time_source: 'list' as const };
		}

		const dayDelta = Math.round((aStartDay - bStartDay) / DAY_MS);
		if (Math.abs(dayDelta) > maxDayDelta) {
			stats.rejected += 1;
			return { ...row, time_source: 'list' as const };
		}

		stats.overridden += 1;
		return {
			...row,
			start_time: window.start,
			end_time: window.end,
			time_source: 'content' as const,
		};
	});

	return { rows: enriched, stats };
};

export const buildGenshinContentUrl = (listUrl: string): string => {
	const contentUrl = String(listUrl).replace('/getAnnList', '/getAnnContent');
	if (contentUrl === listUrl) {
		throw new Error('Genshin list URL does not contain /getAnnList');
	}
	return contentUrl;
};

const fetchContentWithRetry = async (
	url: string,
	timeoutMs: number,
	retries: number,
): Promise<GenshinAnnContentResponse> => {
	const attempts = Math.max(1, Math.floor(retries) + 1);
	let lastError: unknown;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		try {
			const response = await fetchJson<GenshinAnnContentResponse>(url, {
				signal: AbortSignal.timeout(timeoutMs),
			});
			if (response.retcode !== 0) {
				throw new Error(`Genshin getAnnContent retcode=${response.retcode}`);
			}
			return response;
		} catch (error) {
			lastError = error;
			if (attempt + 1 < attempts) {
				await new Promise((resolve) => setTimeout(resolve, CONTENT_RETRY_DELAY_MS));
			}
		}
	}
	throw lastError;
};

/**
 * iCal 用的原神 payload：A 是必需的，B 是可选校准层。
 * B 失败时返回 A 的原始 type 1 组，不影响事件数量和接口可用性。
 */
export const getGenshinCalendarPayload = async (
	listUrl: string,
	options: GenshinPayloadOptions = {},
): Promise<GenshinAnnGroup> => {
	const contentTimeoutMs = options.contentTimeoutMs ?? CONTENT_TIMEOUT_MS;
	const contentRetries = options.contentRetries ?? 1;
	const listTimeoutMs = options.listTimeoutMs ?? LIST_TIMEOUT_MS;

	const contentUrl = buildGenshinContentUrl(listUrl);
	const [listResult, contentResult] = await Promise.allSettled([
		fetchJson<GenshinAnnListResponse>(listUrl, { signal: AbortSignal.timeout(listTimeoutMs) }),
		fetchContentWithRetry(contentUrl, contentTimeoutMs, contentRetries),
	]);

	if (listResult.status === 'rejected') {
		throw new Error(
			(listResult.reason as Error)?.message ?? 'Genshin getAnnList failed',
		);
	}
	if (listResult.value.retcode !== 0) {
		throw new Error(`Genshin getAnnList retcode=${listResult.value.retcode}`);
	}

	const group = listResult.value.data?.list?.find((item) => item.type_id === 1);
	const rows = group?.list ?? [];

	let contentRows: GenshinAnnContentRow[] = [];
	let contentStatus: 'ok' | 'failed' = 'ok';
	if (contentResult.status === 'fulfilled') {
		contentRows = contentResult.value.data?.list ?? [];
	} else {
		contentStatus = 'failed';
		console.warn(
			'Genshin getAnnContent failed, falling back to A:',
			(contentResult.reason as Error)?.message ?? contentResult.reason,
		);
	}

	const { rows: enriched, stats } = enrichGenshinActivities(rows, contentRows);
	console.log(
		JSON.stringify({
			event: 'genshin.anncontent',
			status: contentStatus,
			...stats,
		}),
	);

	return {
		type_id: group?.type_id ?? 1,
		type_label: group?.type_label ?? '活动公告',
		list: enriched,
	};
};
