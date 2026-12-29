import * as cheerio from 'cheerio';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { fetchJson, runBatch, stableId, TIME_FORMAT } from '@/common';
import type {
	NarutoNewsDetail,
	NarutoNewsDetailPayload,
	NarutoNewsListItem,
	NarutoNewsListPayload,
} from './DataType';

dayjs.extend(utc);

/** 列表接口：p0=25 为火影忍者手游，id=18812 为游戏公告标签；pagesize 最大有效 30。 */
export const NARUTO_LIST_URL =
	'https://apps.game.qq.com/wmp/v3.1/?p0=25&p1=searchNewsKeywordsList&page=1&pagesize=30&order=sIdxTime&type=iTag&id=18812&source=web_ingame';
export const NARUTO_DETAIL_API_URL =
	'https://apps.game.qq.com/wmp/v3.1/public/searchNews.php?p0=25&p1=1&source=web_ingame&id=';
export const NARUTO_DETAIL_PAGE_URL = 'https://hyrz.qq.com/web202003/newsDetails.html?aid=';

export const NARUTO_LIST_TIMEOUT_MS = 10_000;
export const NARUTO_DETAIL_TIMEOUT_MS = 8_000;
/** 详情并发上限，和仓库内其他需要批量取详情的适配器保持一致。 */
export const NARUTO_DETAIL_CONCURRENCY = 4;
/** 只看最近 42 天内的更新公告，且最多取最新 6 篇（周更节奏约 6 周）。 */
export const NARUTO_NOTICE_WINDOW_DAYS = 42;
export const NARUTO_MAX_NOTICES = 6;
/**
 * 解析器内部识别「xx:xx 开始」但无结束时间的开放项时使用 start + 30 天作为哨兵，
 * 仅用于纯函数测试/未来扩展；公开适配器不会输出这类估算结束时间，见 extractActivities。
 */
export const NARUTO_OPEN_ENDED_HORIZON_DAYS = 30;

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TITLE_LENGTH = 60;

const TIME_LABEL_SOURCE = '活动时间|招募时间|体验时间';
const TIME_LABEL_LINE_RE = new RegExp(`^\\s*(${TIME_LABEL_SOURCE})\\s*[：:]\\s*`);
const TIME_LABEL_PREFIX_RE = new RegExp(`^\\s*(?:${TIME_LABEL_SOURCE})\\s*[：:]\\s*`);
const HEADING_LINE_RE = /^\s*(?:>{2,}|＞{2,})\s*\S/;

/** 更新/活动向公告标题；排除停机、处罚、公示等非活动公告。 */
const NOTICE_TITLE_INCLUDE_RE = /更新公告|更新维护公告|活动|招募/;
const NOTICE_TITLE_EXCLUDE_RE =
	/停机|停服|处罚|封禁|封号|外挂|作弊|概率公示|公平运营|适龄|防沉迷|实名|FAQ|问卷|调查|声明|道歉|修复公告|版本公告/;

const META_LINE_RE =
	/^(?:参与条件|参与范围|活动范围|活动内容|活动规则|活动说明|活动奖励|活动入口|奖励|奖励内容|概率|说明|注|备注|温馨提示|友情提示|功能优化|异常修复|音乐音效|版本更新|版本优化|最新活动|上架时间|购买时间|领取时间|结束时间|开启时间|赛事时间|决赛时间|赛事看点|赛事介绍)\s*[：:]/;

export interface NarutoActivity {
	id: string;
	title: string;
	start_time: string;
	end_time: string;
	linkUrl: string;
	/** 仅用于「xx 开始」类无官方结束时间的开放项，end_time 为 start + 30 天的展示占位。 */
	openEnded?: boolean;
}

export interface NarutoTimeRange {
	start_time: string;
	end_time: string;
	startMs: number;
	endMs: number;
	openEnded: boolean;
}

interface NarutoActivityDraft extends NarutoActivity {
	titleKey: string;
	startMs: number;
	endMs: number;
	noticeId: string;
}

interface ExtractedNotice {
	notice: NarutoNewsListItem;
	detail: NarutoNewsDetail;
	activities: NarutoActivityDraft[];
}

interface ParsedDateTime {
	year?: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
}

const asRecord = (value: unknown): Record<string, unknown> | null => {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
	return value as Record<string, unknown>;
};

const normalizeId = (value: unknown): string | null => {
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	if (typeof value === 'string') {
		const id = value.trim();
		return id ? id : null;
	}
	return null;
};

export const isNarutoNoticeTitleCandidate = (title: string): boolean => {
	const text = String(title ?? '').trim();
	if (!text) return false;
	return NOTICE_TITLE_INCLUDE_RE.test(text) && !NOTICE_TITLE_EXCLUDE_RE.test(text);
};

const summarizeBusinessMessage = (msg: unknown): string => {
	if (typeof msg === 'string') return msg.replace(/\s+/g, ' ').trim().slice(0, 160);
	const record = asRecord(msg);
	if (!record) return '';
	for (const key of ['msg', 'errmsg', 'error', 'message']) {
		const value = record[key];
		if (typeof value === 'string' && value.trim()) return value.replace(/\s+/g, ' ').trim().slice(0, 160);
	}
	return '';
};

const assertBusinessSuccess = (payload: unknown, kind: 'list' | 'detail', context?: string): Record<string, unknown> => {
	const record = asRecord(payload);
	if (!record) {
		throw new Error(`Naruto ${kind} response malformed: expected JSON object (status=missing)`);
	}
	const status = record.status;
	if (status !== 0 && status !== '0') {
		const detail = summarizeBusinessMessage(record.msg);
		const suffix = context ? ` (${context})` : '';
		throw new Error(
			`Naruto ${kind} API error: status=${status === undefined ? 'missing' : String(status)}${suffix}${detail ? ` msg=${detail}` : ''}`,
		);
	}
	return record;
};

/** 把 JS Date（绝对时刻）映射成北京时间的“墙上时钟”毫秒数；后续月日判断全部用 UTC getter，避免宿主时区影响。 */
const toBeijingWallMs = (date: Date): number => date.getTime() + SHANGHAI_OFFSET_MS;

/** 上游 `YYYY-MM-DD HH:mm[:ss]`（北京时间）→ 墙面时钟毫秒数。 */
export const parseNarutoUpstreamTimestamp = (value: unknown): number | null => {
	if (typeof value !== 'string') return null;
	const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/.exec(value.trim());
	if (!match) return null;
	const second = match[6] === undefined ? 0 : Number(match[6]);
	if (second < 0 || second > 59) return null;
	return buildWallMs(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? 0), Number(match[5] ?? 0));
};

/** 北京时间墙上时钟 → 毫秒数（24:00 由 Date.UTC 自然进位到次日 00:00）。 */
const buildWallMs = (year: number, month: number, day: number, hour: number, minute: number): number | null => {
	if (![year, month, day, hour, minute].every((n) => Number.isInteger(n))) return null;
	if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
	if (minute < 0 || minute > 59) return null;
	if (hour === 24) {
		if (minute !== 0) return null;
	} else if (hour < 0 || hour > 23) {
		return null;
	}
	const check = new Date(Date.UTC(year, month - 1, day));
	if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
	return Date.UTC(year, month - 1, day, hour, minute, 0, 0);
};

const formatWallMs = (wallMs: number): string => dayjs.utc(wallMs).format(TIME_FORMAT);

const formatNowForLog = (now: Date): string => dayjs.utc(toBeijingWallMs(now)).format(TIME_FORMAT);

const pad2 = (value: number): string => String(value).padStart(2, '0');

const toHalfWidthDigits = (text: string): string =>
	text.replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0));

/**
 * 解析前预处理：解码残余 HTML、清理控制字符、全角数字/冒号、各种连接符和「点/时」时间。
 * 例：`12月25日12点至1月3日22点` → `12月25日12:00至1月3日22:00`。
 */
const normalizeTimeExpression = (input: string): string => {
	let text = String(input ?? '');
	if (/[<&]/.test(text)) {
		try {
			text = cheerio.load(`<span>${text}</span>`, null, false).text();
		} catch {
			// 保留原文；后续正则匹配失败会按无法解析跳过。
		}
	}
	text = text
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200d\ufeff\u2060]/g, '')
		.replace(/\r\n?/g, ' ')
		.replace(/[^\S\n]+/g, ' ');
	text = toHalfWidthDigits(text)
		.replace(/：/g, ':')
		.replace(/[～〜~﹣－—–−]/g, '~')
		.replace(/到/g, '至')
		.replace(/(\d{1,2})\s*[点时]\s*(?:(半)|(\d{1,2})\s*分?)?\s*整?/g, (_match, hour: string, half?: string, minute?: string) => {
			const mm = half ? '30' : minute !== undefined ? pad2(Number(minute)) : '00';
			return `${hour}:${mm}`;
		});
	text = text.replace(/\s+/g, ' ').trim().replace(/[。；;，,、]+$/u, '').trim();
	return text.replace(TIME_LABEL_PREFIX_RE, '').trim();
};

const DATE_SRC = String.raw`(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]`;
const TIME_SRC = String.raw`(\d{1,2})\s*:\s*(\d{2})(?:\s*:\s*\d{2})?`;
const CONN_SRC = String.raw`(?:至|~|-)`;
const FULL_RANGE_RE = new RegExp(`^${DATE_SRC}\\s*${TIME_SRC}\\s*${CONN_SRC}\\s*${DATE_SRC}\\s*${TIME_SRC}\\s*$`);
const DAILY_RANGE_RE = new RegExp(
	`^${DATE_SRC}\\s*${CONN_SRC}\\s*${DATE_SRC}\\s*(?:每天|每日)\\s*${TIME_SRC}\\s*${CONN_SRC}\\s*${TIME_SRC}\\s*$`,
);
const OPEN_START_RE = new RegExp(`^${DATE_SRC}\\s*${TIME_SRC}\\s*(?:开始|起|开启)(?:开放)?\\s*$`);

const optionalNumber = (value: string | undefined): number | undefined => (value === undefined ? undefined : Number(value));

const anchorToPseudoMs = (publishedAt: string | number | Date): number | null => {
	if (publishedAt instanceof Date) {
		const ms = publishedAt.getTime();
		return Number.isFinite(ms) ? toBeijingWallMs(publishedAt) : null;
	}
	if (typeof publishedAt === 'number') {
		return Number.isFinite(publishedAt) ? publishedAt + SHANGHAI_OFFSET_MS : null;
	}
	const parsed = parseNarutoUpstreamTimestamp(publishedAt);
	if (parsed !== null) return parsed;
	const fallback = Date.parse(publishedAt);
	return Number.isNaN(fallback) ? null : fallback + SHANGHAI_OFFSET_MS;
};

const candidateStartYears = (anchorYear: number): number[] => {
	const years: number[] = [];
	for (let year = anchorYear - 4; year <= anchorYear + 4; year += 1) years.push(year);
	return years;
};

interface WallInterval {
	startMs: number;
	endMs: number;
	startYear: number;
}

/**
 * 无年份推断核心：
 * - 开始年份在公告年 ±4 年内枚举，取「开始时刻离公告发布时刻最近」的那一年；
 * - 结束年份缺省时先沿用开始年份，若 end <= start 就逐年递推（跨年/闰年 2 月 29 日都能收敛）；
 * - 两端都写明年份时严格校验 end > start，不做跨年猜测。
 * publishedAt 必须是公告时间，不是 now。
 */
const resolveWallInterval = (
	start: ParsedDateTime,
	end: ParsedDateTime,
	anchorMs: number,
): WallInterval | null => {
	const anchorYear = new Date(anchorMs).getUTCFullYear();
	const startYears = start.year !== undefined ? [start.year] : candidateStartYears(anchorYear);
	const candidates: WallInterval[] = [];

	for (const startYear of startYears) {
		const startMs = buildWallMs(startYear, start.month, start.day, start.hour, start.minute);
		if (startMs === null) continue;

		if (end.year !== undefined) {
			const endMs = buildWallMs(end.year, end.month, end.day, end.hour, end.minute);
			if (endMs !== null && endMs > startMs) candidates.push({ startMs, endMs, startYear });
			continue;
		}

		let endMs: number | null = null;
		for (let offset = 0; offset <= 8; offset += 1) {
			const candidate = buildWallMs(startYear + offset, end.month, end.day, end.hour, end.minute);
			if (candidate !== null && candidate > startMs) {
				endMs = candidate;
				break;
			}
		}
		if (endMs !== null) candidates.push({ startMs, endMs, startYear });
	}

	if (candidates.length === 0) return null;

	// 缺年份时，开始日期取离公告时刻最近的那一年：
	// 12 月公告里的 12 月 25 日 → 当年；1 月 1 日 → 次年；10 月公告里复述的 8 月 7 日 → 当年。
	// 以开始时间（而不是整个区间）衡量，避免 "12月25日→12月24日" 被误判成上一年开始。
	const distanceToAnchor = (candidate: WallInterval): number => Math.abs(candidate.startMs - anchorMs);

	let best = candidates[0];
	let bestDistance = Number.POSITIVE_INFINITY;
	let bestDuration = Number.POSITIVE_INFINITY;
	let bestYearPenalty = Number.POSITIVE_INFINITY;
	const explicitEndOnly = end.year !== undefined && start.year === undefined;
	for (const candidate of candidates) {
		const distance = distanceToAnchor(candidate);
		// 只有结束年、开始年缺省时，优先更短的区间（通常同年开始），距离作为次序。
		const duration = explicitEndOnly ? candidate.endMs - candidate.startMs : 0;
		// 同样近时优先公告年。
		const yearPenalty = candidate.startYear === anchorYear ? 0 : 1;
		if (
			distance < bestDistance ||
			(distance === bestDistance && duration < bestDuration) ||
			(distance === bestDistance && duration === bestDuration && yearPenalty < bestYearPenalty)
		) {
			best = candidate;
			bestDistance = distance;
			bestDuration = duration;
			bestYearPenalty = yearPenalty;
		}
	}
	return best;
};

/**
 * 解析一行/一段明确时间表达（可带「活动时间：」前缀）。
 * 支持：带/不带年份、至/到/-/~、HH:mm、点/时、24:00、每日时段、以及「xx:xx 开始」开放项。
 * 无法可靠解析（只写日期无时刻、版本更新后、下次高招更新、缺一端、非法日期等）返回 null。
 */
export const parseNarutoTimeRange = (
	input: string,
	publishedAt: string | number | Date,
): NarutoTimeRange | null => {
	const text = normalizeTimeExpression(input);
	if (!text) return null;
	const anchorMs = anchorToPseudoMs(publishedAt);
	if (anchorMs === null) return null;

	let range: WallInterval | null = null;
	let openEnded = false;

	const full = FULL_RANGE_RE.exec(text);
	if (full) {
		const start: ParsedDateTime = {
			year: optionalNumber(full[1]),
			month: Number(full[2]),
			day: Number(full[3]),
			hour: Number(full[4]),
			minute: Number(full[5]),
		};
		const end: ParsedDateTime = {
			year: optionalNumber(full[6]),
			month: Number(full[7]),
			day: Number(full[8]),
			hour: Number(full[9]),
			minute: Number(full[10]),
		};
		range = resolveWallInterval(start, end, anchorMs);
	} else {
		const daily = DAILY_RANGE_RE.exec(text);
		if (daily) {
			const start: ParsedDateTime = {
				year: optionalNumber(daily[1]),
				month: Number(daily[2]),
				day: Number(daily[3]),
				hour: Number(daily[7]),
				minute: Number(daily[8]),
			};
			const end: ParsedDateTime = {
				year: optionalNumber(daily[4]),
				month: Number(daily[5]),
				day: Number(daily[6]),
				hour: Number(daily[9]),
				minute: Number(daily[10]),
			};
			range = resolveWallInterval(start, end, anchorMs);
		} else {
			const open = OPEN_START_RE.exec(text);
			if (open) {
				const start: ParsedDateTime = {
					year: optionalNumber(open[1]),
					month: Number(open[2]),
					day: Number(open[3]),
					hour: Number(open[4]),
					minute: Number(open[5]),
				};
				const anchorYear = new Date(anchorMs).getUTCFullYear();
				const startYears = start.year !== undefined ? [start.year] : candidateStartYears(anchorYear);
				let bestStart: number | null = null;
				let bestScore = Number.POSITIVE_INFINITY;
				for (const year of startYears) {
					const ms = buildWallMs(year, start.month, start.day, start.hour, start.minute);
					if (ms === null) continue;
					const score = Math.abs(ms - anchorMs);
					if (score < bestScore) {
						bestScore = score;
						bestStart = ms;
					}
				}
				if (bestStart !== null) {
					range = {
						startMs: bestStart,
						endMs: bestStart + NARUTO_OPEN_ENDED_HORIZON_DAYS * DAY_MS,
						startYear: new Date(bestStart).getUTCFullYear(),
					};
					openEnded = true;
				}
			}
		}
	}

	if (!range || range.endMs <= range.startMs) return null;
	return {
		start_time: formatWallMs(range.startMs),
		end_time: formatWallMs(range.endMs),
		startMs: range.startMs,
		endMs: range.endMs,
		openEnded,
	};
};

const BLOCK_TAGS = new Set([
	'p',
	'div',
	'li',
	'tr',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'section',
	'blockquote',
	'ul',
	'ol',
	'table',
]);

interface CheerioLikeNode {
	type?: string;
	data?: string;
	name?: string;
	tagName?: string;
	children?: CheerioLikeNode[];
}

const renderDomText = (node: CheerioLikeNode, output: string[]): void => {
	if (node.type === 'text') {
		if (typeof node.data === 'string') output.push(node.data);
		return;
	}
	if (node.type === 'script' || node.type === 'style') return;
	const tag = (node.tagName ?? node.name ?? '').toLowerCase();
	if (tag === 'br') {
		output.push('\n');
		return;
	}
	const isBlock = Boolean(tag && BLOCK_TAGS.has(tag));
	if (isBlock) output.push('\n');
	if (Array.isArray(node.children)) {
		for (const child of node.children) renderDomText(child, output);
	}
	if (isBlock) output.push('\n');
};

/**
 * 公告 HTML → 去空行文本行。保留块级/br 换行，span 不换行；
 * 自动解码 &nbsp; &ge; &gt; 等实体，去掉 C0 控制字符（实测正文里出现过 \x05 粘连日期）。
 */
export const narutoHtmlToLines = (html: string): string[] => {
	if (typeof html !== 'string' || !html) return [];
	const $ = cheerio.load(html, null, false);
	const output: string[] = [];
	const root = $.root()[0] as unknown as CheerioLikeNode | undefined;
	if (root) renderDomText(root, output);
	const raw = output
		.join('')
		.replace(/\r\n?/g, '\n')
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200d\ufeff\u2060]/g, '')
		.replace(/[^\S\n]+/g, ' ');
	return raw
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
};

/** 清洗 >>> 标题：去标记、去首尾装饰符、归一空白；空/纯符号/超长返回 null。 */
export const cleanNarutoTitle = (raw: unknown): string | null => {
	if (typeof raw !== 'string') return null;
	let title = raw
		.replace(/[\u0000-\u001f\u007f\u200b-\u200d\ufeff]/g, ' ')
		.replace(/^\s*(?:>{2,}|＞{2,})\s*/u, '')
		.replace(/^[\s◆◇■□●○★☆✦✧❖※▶►▷▸·•_=~-]+/u, '')
		.replace(/[\s◆◇■□●○★☆✦✧❖※◀◁◂·•_=~-]+$/u, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!title) return null;
	if (!/[\p{L}\p{N}]/u.test(title)) return null;
	if (Array.from(title).length > MAX_TITLE_LENGTH) return null;
	title = title.replace(/[。；;，,、]+$/u, '').trim();
	return title || null;
};

export const normalizeNarutoTitleKey = (title: string): string =>
	title
		.normalize('NFKC')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();

const isPlausiblePlainTitle = (line: string): boolean => {
	if (!line || HEADING_LINE_RE.test(line)) return false;
	if (META_LINE_RE.test(line)) return false;
	if (/[：:]/.test(line)) return false;
	if (/[。；;，,、！？!?]$/.test(line)) return false;
	if (/^(?:功能优化|异常修复|音乐音效|最新活动|版本更新|版本优化|活动期间|活动结束后|温馨提示|友情提示)/.test(line)) return false;
	return cleanNarutoTitle(line) !== null;
};

export const normalizeNarutoImageUrl = (value: unknown): string | undefined => {
	if (typeof value !== 'string') return undefined;
	let url = value.replace(/&amp;/gi, '&').trim();
	if (!url) return undefined;
	if (url.startsWith('//')) url = `https:${url}`;
	else if (/^http:\/\//i.test(url)) url = `https://${url.slice(7)}`;
	else if (url.startsWith('/')) url = `https://hyrz.qq.com${url}`;
	else if (!/^https:\/\//i.test(url)) return undefined;
	return url;
};

const extractActivities = (rawDetail: NarutoNewsDetail): NarutoActivityDraft[] => {
	const record = asRecord(rawDetail);
	if (!record) throw new Error('Naruto detail response malformed: msg is not an object (status=0)');
	const noticeId = normalizeId(record.iNewsId);
	if (!noticeId) throw new Error('Naruto detail response malformed: msg.iNewsId missing (status=0)');
	const content = record.sContent;
	if (typeof content !== 'string') {
		throw new Error(`Naruto notice ${noticeId} malformed: msg.sContent missing or not string (status=0)`);
	}
	const sIdxTime = typeof record.sIdxTime === 'string' ? record.sIdxTime : undefined;
	const sCreated = typeof record.sCreated === 'string' ? record.sCreated : undefined;
	const publishRaw = parseNarutoUpstreamTimestamp(sIdxTime) !== null ? sIdxTime : parseNarutoUpstreamTimestamp(sCreated) !== null ? sCreated : null;
	if (!publishRaw) {
		throw new Error(`Naruto notice ${noticeId} malformed: invalid sIdxTime/sCreated publish time (status=0)`);
	}

	const detail = rawDetail;
	const lines = narutoHtmlToLines(content);
	const linkUrl = `${NARUTO_DETAIL_PAGE_URL}${encodeURIComponent(noticeId)}`;
	const drafts: NarutoActivityDraft[] = [];
	const occurrences = new Map<string, number>();
	let lastHeading: string | null = null;
	let lastAcceptedTitle: string | null = null;

	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index];
		if (HEADING_LINE_RE.test(line)) {
			lastHeading = line;
			lastAcceptedTitle = null;
			continue;
		}
		if (!TIME_LABEL_LINE_RE.test(line)) continue;

		const previous = index > 0 ? lines[index - 1] : '';
		let titleSource: string | null = null;
		if (previous && HEADING_LINE_RE.test(previous)) titleSource = previous;
		else if (previous && isPlausiblePlainTitle(previous)) titleSource = previous;
		else titleSource = lastAcceptedTitle ?? lastHeading;

		const title = cleanNarutoTitle(titleSource);
		if (!title) continue;
		let range = parseNarutoTimeRange(line, publishRaw);
		if (!range) {
			// 少数富文本会把同一行时间用 <br> 拆成两行（如 "12:00<br>至1月3日22:00"）：
			// 只向后拼接 1~2 行看起来仍是时间片段的内容，遇到标题/元信息/普通句子立即停止。
			let joined = line;
			for (let extra = 1; extra <= 2 && index + extra < lines.length; extra += 1) {
				const next = lines[index + extra];
				if (!next || HEADING_LINE_RE.test(next) || TIME_LABEL_LINE_RE.test(next) || META_LINE_RE.test(next)) break;
				if (next.length > 48 || !/\d/.test(next) || !/[月日号:：点时至到~-]/.test(next)) break;
				joined = `${joined} ${next}`;
				range = parseNarutoTimeRange(joined, publishRaw);
				if (range) break;
			}
		}
		// 只有开始、没有官方结束时间的开放项不进入日历，避免把估算结束时间展示成官方排期。
		if (!range || range.openEnded) continue;
		lastAcceptedTitle = titleSource;

		const titleKey = normalizeNarutoTitleKey(title);
		const countKey = `${titleKey}\u0000${range.start_time}`;
		const occurrence = occurrences.get(countKey) ?? 0;
		occurrences.set(countKey, occurrence + 1);
		const id = stableId('naruto', `${range.start_time}#${occurrence}`, titleKey);

		const draft: NarutoActivityDraft = {
			id,
			title,
			start_time: range.start_time,
			end_time: range.end_time,
			linkUrl,
			titleKey,
			startMs: range.startMs,
			endMs: range.endMs,
			noticeId,
		};
		if (range.openEnded) draft.openEnded = true;
		drafts.push(draft);
	}
	return drafts;
};

const toPublicActivity = (draft: NarutoActivityDraft): NarutoActivity => {
	const activity: NarutoActivity = {
		id: draft.id,
		title: draft.title,
		start_time: draft.start_time,
		end_time: draft.end_time,
		linkUrl: draft.linkUrl,
	};
	if (draft.openEnded) activity.openEnded = true;
	return activity;
};

const assertValidNow = (now: Date): number => {
	const ms = now.getTime();
	if (!Number.isFinite(ms)) throw new Error('Naruto: invalid `now` Date');
	return toBeijingWallMs(now);
};

/**
 * 纯函数：解析一篇官方更新公告详情，返回当前未结束（end_time > now）的活动。
 * now 只用于过滤，不参与年份推断；年份一律以公告 sIdxTime/sCreated 为锚点。
 */
export const parseNarutoNotice = (msg: NarutoNewsDetail, now: Date = new Date()): NarutoActivity[] => {
	const nowWallMs = assertValidNow(now);
	return extractActivities(msg)
		.filter((activity) => activity.endMs > nowWallMs)
		.map(toPublicActivity);
};

interface FetchedNotice {
	notice: NarutoNewsListItem;
	detail: NarutoNewsDetail;
}

const listDetailUrl = (id: string): string => `${NARUTO_DETAIL_API_URL}${encodeURIComponent(id)}`;

/**
 * 真实抓取：第一页 30 条列表 → 近 42 天最新最多 6 篇活动/更新公告 → 并发 ≤4 拉详情 → 解析 → 按标题取最新公告版本 → now 过滤。
 * 任何上游异常/结构漂移/最终 0 条有效活动都会抛错，绝不静默返回空数组。
 */
export const getNarutoEventData = async (now: Date = new Date()): Promise<NarutoActivity[]> => {
	const nowWallMs = assertValidNow(now);

	const listPayload = await fetchJson<NarutoNewsListPayload>(NARUTO_LIST_URL, {
		signal: AbortSignal.timeout(NARUTO_LIST_TIMEOUT_MS),
	});
	const listRecord = assertBusinessSuccess(listPayload, 'list');
	const listMsg = asRecord(listRecord.msg);
	if (!listMsg || !Array.isArray(listMsg.result)) {
		throw new Error('Naruto list response malformed: msg.result is not an array (status=0)');
	}

	const cutoffMs = nowWallMs - NARUTO_NOTICE_WINDOW_DAYS * DAY_MS;
	const candidates: { item: NarutoNewsListItem; id: string; publishMs: number }[] = [];
	for (let index = 0; index < listMsg.result.length; index += 1) {
		const rawItem = asRecord(listMsg.result[index]);
		if (!rawItem) throw new Error(`Naruto list response malformed: result[${index}] is not an object`);
		const id = normalizeId(rawItem.iNewsId);
		const title = rawItem.sTitle;
		if (!id || typeof title !== 'string') {
			throw new Error(`Naruto list response malformed: result[${index}] missing iNewsId/sTitle`);
		}
		if (!isNarutoNoticeTitleCandidate(title)) continue;
		const publishMs = parseNarutoUpstreamTimestamp(rawItem.sIdxTime) ?? parseNarutoUpstreamTimestamp(rawItem.sCreated);
		if (publishMs === null) {
			throw new Error(`Naruto list response malformed: notice ${id} missing valid sIdxTime/sCreated`);
		}
		if (publishMs > nowWallMs || publishMs < cutoffMs) continue;
		candidates.push({ item: rawItem as unknown as NarutoNewsListItem, id, publishMs });
	}

	candidates.sort((a, b) => b.publishMs - a.publishMs || b.id.localeCompare(a.id));
	const selected = candidates.slice(0, NARUTO_MAX_NOTICES);
	if (selected.length === 0) {
		throw new Error(
			`Naruto returned no active activities: no candidate update notices in last ${NARUTO_NOTICE_WINDOW_DAYS} days (list=${listMsg.result.length}, now=${formatNowForLog(now)})`,
		);
	}

	const batch = await runBatch({
		items: selected,
		concurrency: NARUTO_DETAIL_CONCURRENCY,
		label: 'Naruto',
		idOf: (entry) => entry.id,
		mapper: async ({ item, id }) => {
			const detailPayload = await fetchJson<NarutoNewsDetailPayload>(listDetailUrl(id), {
				signal: AbortSignal.timeout(NARUTO_DETAIL_TIMEOUT_MS),
			});
			const detailRecord = assertBusinessSuccess(detailPayload, 'detail', `id=${id}`);
			const detail = asRecord(detailRecord.msg);
			if (!detail) {
				throw new Error(`Naruto detail response malformed: msg is not an object (status=0, id=${id})`);
			}
			if (typeof detail.sContent !== 'string') {
				throw new Error(`Naruto detail response malformed: msg.sContent missing or not string (status=0, id=${id})`);
			}
			// 详情偶发缺 iNewsId/sIdxTime 时用列表同条数据兜底，正文必须来自详情。
			const merged: NarutoNewsDetail = {
				...(detail as unknown as NarutoNewsDetail),
				iNewsId: normalizeId(detail.iNewsId) ?? id,
				sTitle: typeof detail.sTitle === 'string' && detail.sTitle ? detail.sTitle : item.sTitle,
			};
			if (!merged.sIdxTime && !merged.sCreated) {
				merged.sIdxTime = item.sIdxTime;
				merged.sCreated = item.sCreated;
			}
			const fetched: FetchedNotice = { notice: item, detail: merged };
			return fetched;
		},
	});

	if (batch.values.length === 0) {
		throw new Error(`Naruto returned no active activities: all ${selected.length} detail requests failed`);
	}

	// runBatch 保留输入顺序；按公告发布时间（sIdxTime 优先）从新到旧取版本。
	const ordered = [...batch.values].sort((a, b) => {
		const aTime = parseNarutoUpstreamTimestamp(a.detail.sIdxTime) ?? parseNarutoUpstreamTimestamp(a.detail.sCreated) ?? 0;
		const bTime = parseNarutoUpstreamTimestamp(b.detail.sIdxTime) ?? parseNarutoUpstreamTimestamp(b.detail.sCreated) ?? 0;
		return bTime - aTime || String(b.detail.iNewsId).localeCompare(String(a.detail.iNewsId));
	});

	const supersededTitleKeys = new Set<string>();
	const mergedDrafts: NarutoActivityDraft[] = [];
	for (const { detail } of ordered) {
		const drafts = extractActivities(detail);
		const localTitleKeys = new Set<string>();
		for (const draft of drafts) {
			// 同一篇保留全部同名阶段（用开始时间/出现序号区分）；更早公告的同名版本整组让位给最新公告。
			if (supersededTitleKeys.has(draft.titleKey)) continue;
			localTitleKeys.add(draft.titleKey);
			mergedDrafts.push(draft);
		}
		for (const key of localTitleKeys) supersededTitleKeys.add(key);
	}

	const active = mergedDrafts
		.filter((activity) => activity.endMs > nowWallMs)
		.sort(
			(a, b) =>
				a.startMs - b.startMs ||
				a.endMs - b.endMs ||
				a.title.localeCompare(b.title, 'zh-Hans-CN') ||
				a.id.localeCompare(b.id),
		)
		.map(toPublicActivity);

	if (active.length === 0) {
		throw new Error(
			`Naruto returned no active activities: notices=${batch.values.length}, failedDetails=${batch.failures.length}, parsed=${mergedDrafts.length}, now=${formatNowForLog(now)}`,
		);
	}
	return active;
};
