import * as cheerio from 'cheerio';
import { runBatch } from '@/common/batch';
import { fetchUpstream } from '@/common/http';
import type {
	YanyunActivity,
	YanyunBoundPrecision,
	YanyunDetail,
	YanyunListItem,
	YanyunSection,
	YanyunTextBlock,
	YanyunTimeRange,
} from './DataType';

export const YANYUN_ORIGIN = 'https://www.yysls.cn';
export const YANYUN_OFFICIAL_LIST_URL = `${YANYUN_ORIGIN}/news/official/index.html`;

/**
 * 线上抓取预算：只看官方新闻最近 45 天、最多 2 个静态列表页（每页 12 条）。
 * 2026-12-28 实测：第 1 页最早 12-07，第 2 页最早 11-06；45 天窗口止于 11-13，共 22 条候选。
 * 不抓 /news/update/（2026 年版本更新公告正文为纯图，不能靠 OCR 造假），也不抓停更的 acitivity。
 */
export const YANYUN_FETCH_POLICY = {
	lookbackDays: 45,
	maxListPages: 2,
	pageSize: 12,
	listTimeoutMs: 10_000,
	detailTimeoutMs: 9_000,
	detailConcurrency: 4,
} as const;

const USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 站点是国服公告，无时区字段，统一按北京时间（UTC+8，无夏令时）落到本地钟面。 */
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 日期无时刻时的约定：开始取游戏日常刷新 05:00，结束取当日 23:59（均标记 date）。 */
const DEFAULT_START = { hour: 5, minute: 0 };
const DEFAULT_END = { hour: 23, minute: 59 };
/** 「版本更新后/维护后」没有官方时刻，沿用仓库 NTE 适配器的日常刷新锚点并标记 anchor。 */
const ANCHOR_START = { hour: 5, minute: 0 };

export interface YanyunExtractOptions {
	/** 是否保留 `日期 + 版本更新后/维护后` 起点；默认保留，startPrecision='anchor'。 */
	includeAnchoredStarts: boolean;
	/** 是否保留 `日期 + 限时 N 天` 的显式时长；默认保留，endPrecision='duration'。 */
	includeDurationStarts: boolean;
}

export const DEFAULT_YANYUN_EXTRACT_OPTIONS: YanyunExtractOptions = {
	includeAnchoredStarts: true,
	includeDurationStarts: true,
};

// ---------------------------------------------------------------------------
// 文本与时间基础工具
// ---------------------------------------------------------------------------

const normalizeSpace = (value: string) =>
	value
		.replace(/[\u00a0\u3000]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

interface LocalParts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
}

const pad2 = (value: number) => String(value).padStart(2, '0');

const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInMonth = (year: number, month: number) => {
	if (month === 2) return isLeapYear(year) ? 29 : 28;
	return [4, 6, 9, 11].includes(month) ? 30 : 31;
};

const isValidCalendarDate = (year: number, month: number, day: number) =>
	year >= 2000 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);

/** 把北京时间钟面转成绝对毫秒。hour=24 由 Date.UTC 自动进位到次日 00:00。 */
const localToEpoch = (parts: LocalParts): number | null => {
	if (!isValidCalendarDate(parts.year, parts.month, parts.day)) return null;
	if (parts.hour < 0 || parts.hour > 24 || parts.minute < 0 || parts.minute > 59) return null;
	if (parts.hour === 24 && parts.minute !== 0) return null;
	return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - BEIJING_OFFSET_MS;
};

const epochToLocal = (epochMs: number): LocalParts => {
	const date = new Date(epochMs + BEIJING_OFFSET_MS);
	return {
		year: date.getUTCFullYear(),
		month: date.getUTCMonth() + 1,
		day: date.getUTCDate(),
		hour: date.getUTCHours(),
		minute: date.getUTCMinutes(),
	};
};

const formatLocal = (parts: LocalParts) =>
	`${String(parts.year).padStart(4, '0')}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}`;

const formatEpoch = (epochMs: number) => formatLocal(epochToLocal(epochMs));

const shanghaiDayNumber = (epochMs: number) => {
	const local = epochToLocal(epochMs);
	return Date.UTC(local.year, local.month - 1, local.day) / DAY_MS;
};

const parsePublishDate = (dateText: string) => {
	const match = dateText.match(/(20\d{2})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})/);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (!isValidCalendarDate(year, month, day)) return null;
	return { year, month, day };
};

const parseLocalTimeString = (value: string): LocalParts | null => {
	const match = value.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
	if (!match) return null;
	return {
		year: Number(match[1]),
		month: Number(match[2]),
		day: Number(match[3]),
		hour: Number(match[4]),
		minute: Number(match[5]),
	};
};

// ---------------------------------------------------------------------------
// 列表页 / 详情页 HTML 解析
// ---------------------------------------------------------------------------

const normalizeResourceUrl = (raw: string | undefined): string => {
	if (!raw) return '';
	let value = raw.trim();
	if (!value) return '';
	if (value.startsWith('//')) value = `https:${value}`;
	try {
		const url = new URL(value, YANYUN_ORIGIN);
		if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
		if (url.protocol === 'http:') url.protocol = 'https:';
		return url.href;
	} catch {
		return '';
	}
};

const canonicalArticleUrl = (href: string | undefined): string => {
	if (!href) return '';
	try {
		const url = new URL(href.trim(), `${YANYUN_ORIGIN}/news/official/`);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
		if (url.hostname === 'yysls.cn') url.hostname = 'www.yysls.cn';
		if (url.hostname !== 'www.yysls.cn') return '';
		url.protocol = 'https:';
		url.hash = '';
		return url.href;
	} catch {
		return '';
	}
};

/**
 * 解析官方新闻列表（/news/official/index.html 或 index_N.html）。
 * 列表日期只有 M/D，只用于候选窗口；结构缺失或 0 条视为上游模板异常并抛错。
 */
export const parseYanyunListHtml = (html: string): YanyunListItem[] => {
	const $ = cheerio.load(html);
	const list = $('.news-list').first();
	if (list.length === 0) throw new Error('Yanyun list template missing .news-list');
	const items: YanyunListItem[] = [];
	list.find('a.news').each((_, element) => {
		const $anchor = $(element);
		const url = canonicalArticleUrl($anchor.attr('href'));
		if (!url) return;
		let title = normalizeSpace($anchor.attr('title') ?? '');
		if (!title) {
			const $title = $anchor.find('.news-tit').first().clone();
			$title.find('.news-label').remove();
			title = normalizeSpace($title.text());
		}
		if (!title) title = normalizeSpace($anchor.text());
		items.push({
			title,
			url,
			label: normalizeSpace($anchor.find('.news-label').first().text()),
			summary: normalizeSpace($anchor.find('.news-text').first().text()),
			listDate: normalizeSpace($anchor.find('.date-day').first().text()),
		});
	});
	if (items.length === 0) throw new Error('Yanyun list template has no a.news items');
	return items;
};

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const SKIP_TAGS = new Set(['style', 'script', 'noscript', 'template', 'img', 'br']);

const isVisualNote = (text: string) => {
	if (/^[*＊※]/.test(text) && text.length <= 60) return true;
	return (
		text.length <= 60 &&
		/(预研中|请以(?:最终|实际)(?:上线|效果|为准)|开发中画面|实机效果更佳|仅供参考|捏脸来源|数据选取截止)/.test(text)
	);
};

/**
 * 把正文扁平为段落/标题块：
 * - 去掉 style/script 与「*预研中效果…」注释，避免把 CSS 或免责声明当时效；
 * - 语义 h1-h6 直接作为标题；
 * - 公众号模板里整段仅由 <strong>/<b> 组成的短段落视作强调型标题（常为两行：品类 + 【名称】）；
 * - section/div 只作容器递归展开，保留段落边界。
 */
const flattenArtText = ($: cheerio.CheerioAPI, root: any): YanyunTextBlock[] => {
	const blocks: YanyunTextBlock[] = [];
	const pushBlock = (tag: string, element: any) => {
		const $el = $(element);
		const text = normalizeSpace($el.text());
		if (!text || isVisualNote(text)) return;
		let heading = HEADING_TAGS.has(tag);
		let headingKind: YanyunTextBlock['headingKind'] = heading ? 'semantic' : undefined;
		if (!heading && tag === 'p') {
			const bold = normalizeSpace($el.find('strong,b').text()).replace(/\s+/g, '');
			const all = text.replace(/\s+/g, '');
			if (bold.length > 0 && bold === all && text.length <= 40) {
				heading = true;
				headingKind = 'emphasis';
			}
		}
		blocks.push({ text, heading, ...(headingKind ? { headingKind } : {}), tag });
	};
	const visit = (container: any) => {
		$(container)
			.children()
			.each((_, child: any) => {
				const tag = String(child.tagName ?? '').toLowerCase();
				if (!tag || SKIP_TAGS.has(tag)) return;
				if (HEADING_TAGS.has(tag) || tag === 'p' || tag === 'li' || tag === 'blockquote') {
					pushBlock(tag, child);
					return;
				}
				const hasBlockDescendant = $(child).find('p,h1,h2,h3,h4,h5,h6,li,blockquote').length > 0;
				if (hasBlockDescendant) {
					visit(child);
					return;
				}
				if (normalizeSpace($(child).text())) {
					pushBlock(tag === 'section' || tag === 'div' || tag === 'article' ? 'p' : tag, child);
				}
			});
	};
	visit(root);
	return blocks;
};

type YanyunRawBlock =
	| { kind: 'heading'; text: string; headingKind: 'semantic' | 'emphasis'; tag: string }
	| { kind: 'text'; text: string; tag: string }
	| { kind: 'image'; url: string; tag: string };

/**
 * 按 DOM 顺序读取 .artText：保留 h1-h6、整段加粗的短标题、正文段落和正文内图片。
 * 与 flattenArtText 的兼容输出不同，这里不跳过 img，供小节级标题—时间—图隔离使用。
 */
const parseYanyunDomBlocks = ($: cheerio.CheerioAPI, root: any): YanyunRawBlock[] => {
	const blocks: YanyunRawBlock[] = [];
	const pushText = (raw: string, tag: string, strongAll: boolean, headingKind?: 'semantic' | 'emphasis') => {
		const normalized = normalizeSpace(raw);
		if (!normalized || isVisualNote(normalized)) return;
		if (/^\.video_ctn|background\s*:|^\{|^\}/i.test(normalized)) return;
		let kind: 'semantic' | 'emphasis' | undefined = headingKind;
		if (!kind && strongAll) {
			const compact = normalized.replace(/\s+/g, '');
			if (compact.length <= 40 && !/[。！？!?]$/.test(normalized)) kind = 'emphasis';
		}
		if (kind) blocks.push({ kind: 'heading', text: normalized, headingKind: kind, tag });
		else blocks.push({ kind: 'text', text: normalized, tag });
	};
	const walkInline = (node: any, buf: { value: string }) => {
		if (node.type === 'text') {
			buf.value += node.data ?? '';
			return;
		}
		if (node.type !== 'tag') return;
		const tag = String(node.tagName ?? '').toLowerCase();
		if (!tag || tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') return;
		if (tag === 'img') {
			const url = normalizeResourceUrl($(node).attr('src') ?? $(node).attr('data-src') ?? '');
			if (url) blocks.push({ kind: 'image', url, tag: 'img' });
			return;
		}
		if (tag === 'br') {
			buf.value += '\n';
			return;
		}
		for (const child of node.children ?? []) walkInline(child, buf);
	};
	const processBlockElement = (el: any, tag: string, headingKind?: 'semantic' | 'emphasis') => {
		const buf = { value: '' };
		for (const child of el.children ?? []) walkInline(child, buf);
		const normalized = normalizeSpace(buf.value);
		if (!normalized) return;
		const strongText = normalizeSpace($(el).find('strong,b').text()).replace(/\s+/g, '');
		const strongAll = Boolean(strongText) && strongText === normalized.replace(/\s+/g, '');
		pushText(buf.value, tag, strongAll, headingKind);
	};
	const walk = (node: any) => {
		if (node.type !== 'tag') return;
		const tag = String(node.tagName ?? '').toLowerCase();
		if (!tag || tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template' || tag === 'hr') return;
		if (tag === 'img') {
			const url = normalizeResourceUrl($(node).attr('src') ?? $(node).attr('data-src') ?? '');
			if (url) blocks.push({ kind: 'image', url, tag: 'img' });
			return;
		}
		if (/^h[1-6]$/.test(tag)) {
			const text = normalizeSpace($(node).text());
			if (text) pushText(text, tag, false, 'semantic');
			return;
		}
		if (tag === 'p' || tag === 'li' || tag === 'blockquote') {
			processBlockElement(node, tag);
			return;
		}
		const hasBlockDescendant = $(node).find('p,li,blockquote,h1,h2,h3,h4,h5,h6,section,div,article,figure,table,ul,ol').length > 0;
		if (hasBlockDescendant) {
			for (const child of node.children ?? []) walk(child);
			return;
		}
		processBlockElement(node, tag);
	};
	const container = root?.[0] ?? root;
	for (const child of container?.children ?? []) walk(child);

	// 公众号模板会把「品类」和「名称」拆成相邻两个加粗小节；无正文/图片间隔时合并。
	const merged: YanyunRawBlock[] = [];
	for (const block of blocks) {
		const previous = merged[merged.length - 1];
		if (block.kind === 'heading' && previous?.kind === 'heading') {
			const joined = joinHeadingParts([previous.text, block.text]);
			if (joined.length <= 60 && !/[。！？!?]$/.test(joined)) {
				previous.text = joined;
				continue;
			}
		}
		merged.push({ ...block });
	}
	return merged;
};

/** 把原始 DOM 块切成小节，并把非分隔图片归属到所在小节。 */
const buildYanyunSections = (rawBlocks: YanyunRawBlock[]): YanyunSection[] => {
	const imageFrequency = new Map<string, number>();
	for (const block of rawBlocks) {
		if (block.kind === 'image') imageFrequency.set(block.url, (imageFrequency.get(block.url) ?? 0) + 1);
	}
	const isDecorativeImage = (url: string) =>
		(imageFrequency.get(url) ?? 0) >= 3 || /video_cover_default_big|sixhorse\/static\/image/i.test(url);
	const sections: YanyunSection[] = [];
	let current: YanyunSection = { heading: '', blocks: [], images: [], imageTextIndexes: [] };
	const flush = () => {
		if (current.heading || current.blocks.length > 0 || current.images.length > 0) sections.push(current);
	};
	for (const block of rawBlocks) {
		if (block.kind === 'heading') {
			flush();
			current = { heading: block.text, headingKind: block.headingKind, blocks: [], images: [], imageTextIndexes: [] };
		} else if (block.kind === 'image') {
			if (!isDecorativeImage(block.url) && !current.images.includes(block.url)) {
				current.images.push(block.url);
				current.imageTextIndexes?.push(current.blocks.length);
			}
		} else {
			current.blocks.push({ text: block.text, heading: false, tag: block.tag });
		}
	}
	flush();
	return sections;
};

/**
 * 解析详情页 PC 模板（h1.artTitle / .artDate .txt / .artText）。
 * 标题、日期或正文容器缺失视为上游模板异常（抛错），由调用方按请求失败处理。
 */
export const parseYanyunDetail = (html: string): YanyunDetail => {
	const $ = cheerio.load(html);
	const title = normalizeSpace($('.artTitle').first().text());
	const dateText = normalizeSpace($('.artDate .txt').first().text());
	const publishDate = parsePublishDate(dateText);
	const body = $('.artText').first();
	if (!title || !publishDate || body.length === 0) {
		throw new Error('Yanyun detail template missing .artTitle/.artDate/.artText');
	}
	const banner = normalizeResourceUrl((body.find('img').first().attr('src') ?? body.find('img').first().attr('data-src')) || '');
	const blocks = flattenArtText($, body);
	const sections = buildYanyunSections(parseYanyunDomBlocks($, body));
	const textLength = blocks.reduce((total, block) => total + block.text.length, 0);
	const imageCount = body.find('img').length;
	return {
		title,
		publishDate: `${String(publishDate.year).padStart(4, '0')}-${pad2(publishDate.month)}-${pad2(publishDate.day)}`,
		banner,
		blocks,
		sections,
		textLength,
		imageCount,
		imageOnly: textLength === 0 && imageCount > 0,
	};
};

// ---------------------------------------------------------------------------
// 正文时间抽取：先扫描日期边界，再按「边界 + 分隔词 + 边界」成对解析
// ---------------------------------------------------------------------------

interface ScannedBound {
	startIndex: number;
	endIndex: number;
	explicitYear?: number;
	relativeNextYear: boolean;
	month: number;
	day: number;
	hasTime: boolean;
	hour: number;
	minute: number;
	badTime: boolean;
	anchor: boolean;
}

const WEEKDAY_SUFFIX_RE = /^\s*[（(]\s*(?:周|星期|礼拜)[一二三四五六日天]\s*[）)]/;
const ANCHOR_AT_RE = /^\s*(?:版本更新完成后|版本更新后|更新维护后|维护后|更新后|开服后)/;
const TIME_AT_RE =
	/^\s*(凌晨|早上|早晨|上午|中午|下午|晚上|晚间)?\s*(\d{1,2})\s*(?::\s*(\d{2})(?::\s*(\d{2}))?|点\s*(?:(整)|(\d{1,2})\s*分?)?|时\s*(?:(\d{1,2})\s*分?)?)/;

const scanDateBounds = (text: string): ScannedBound[] => {
	const bounds: ScannedBound[] = [];
	const dateRe = /(?:(20\d{2})\s*年\s*|(次年|翌年|第二年)\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g;
	let match: RegExpExecArray | null;
	while ((match = dateRe.exec(text)) !== null) {
		const startIndex = match.index;
		let cursor = dateRe.lastIndex;
		const yearToken = match[1];
		const month = Number(match[3]);
		const day = Number(match[4]);
		const restAfterDate = text.slice(cursor);
		const weekday = restAfterDate.match(WEEKDAY_SUFFIX_RE);
		if (weekday) cursor += weekday[0].length;
		let anchor = false;
		let hasTime = false;
		let hour = 0;
		let minute = 0;
		let badTime = false;
		const anchorMatch = text.slice(cursor).match(ANCHOR_AT_RE);
		if (anchorMatch) {
			anchor = true;
			cursor += anchorMatch[0].length;
		} else {
			const timeMatch = text.slice(cursor).match(TIME_AT_RE);
			if (timeMatch) {
				hasTime = true;
				const period = timeMatch[1] ?? '';
				hour = Number(timeMatch[2]);
				minute = Number(timeMatch[3] ?? timeMatch[6] ?? timeMatch[7] ?? 0);
				if (['下午', '晚上', '晚间'].includes(period) && hour < 12) hour += 12;
				if (period === '凌晨' && hour === 12) hour = 0;
				if (hour > 24 || minute > 59 || (hour === 24 && minute !== 0)) badTime = true;
				cursor += timeMatch[0].length;
			}
		}
		bounds.push({
			startIndex,
			endIndex: cursor,
			...(yearToken ? { explicitYear: Number(yearToken) } : {}),
			relativeNextYear: Boolean(match[2]),
			month,
			day,
			hasTime,
			hour,
			minute,
			badTime,
			anchor,
		});
	}
	return bounds;
};

const pickNearestYear = (month: number, day: number, publish: { year: number; month: number; day: number }) => {
	let bestYear = publish.year;
	let bestDiff = Number.POSITIVE_INFINITY;
	const publishUtc = Date.UTC(publish.year, publish.month - 1, publish.day);
	for (let year = publish.year - 1; year <= publish.year + 1; year += 1) {
		if (!isValidCalendarDate(year, month, day)) continue;
		const diff = Math.abs(Date.UTC(year, month - 1, day) - publishUtc);
		if (diff < bestDiff || (diff === bestDiff && year > bestYear)) {
			bestDiff = diff;
			bestYear = year;
		}
	}
	return Number.isFinite(bestDiff) ? bestYear : null;
};

const resolveAnchoredDate = (
	bound: ScannedBound,
	publish: { year: number; month: number; day: number },
): { startMs: number; startPrecision: Exclude<YanyunBoundPrecision, 'duration'> } | null => {
	if (bound.badTime || !isValidCalendarDate(2000, bound.month, bound.day) || bound.relativeNextYear) return null;
	let year: number;
	if (bound.explicitYear !== undefined) year = bound.explicitYear;
	else {
		const picked = pickNearestYear(bound.month, bound.day, publish);
		if (picked === null) return null;
		year = picked;
	}
	let hour: number;
	let minute: number;
	let precision: Exclude<YanyunBoundPrecision, 'duration'>;
	if (bound.anchor) {
		hour = ANCHOR_START.hour;
		minute = ANCHOR_START.minute;
		precision = 'anchor';
	} else if (bound.hasTime) {
		hour = bound.hour;
		minute = bound.minute;
		precision = 'exact';
	} else {
		hour = DEFAULT_START.hour;
		minute = DEFAULT_START.minute;
		precision = 'date';
	}
	const epoch = localToEpoch({ year, month: bound.month, day: bound.day, hour, minute });
	if (epoch === null) return null;
	return { startMs: epoch, startPrecision: precision };
};

interface ResolvedRangeInternal extends YanyunTimeRange {
	startIndex: number;
	endIndex: number;
	startMs: number;
	endMs: number;
}

const resolveRange = (
	first: ScannedBound,
	second: ScannedBound,
	publish: { year: number; month: number; day: number },
): ResolvedRangeInternal | null => {
	if (first.badTime || second.badTime || first.relativeNextYear) return null;
	if (!isValidCalendarDate(2000, first.month, first.day) || !isValidCalendarDate(2000, second.month, second.day)) return null;
	let startYear: number;
	if (first.explicitYear !== undefined) {
		startYear = first.explicitYear;
	} else if (second.explicitYear !== undefined) {
		const picked = pickNearestYear(first.month, first.day, publish);
		if (picked === null) return null;
		startYear = picked;
	} else {
		const picked = pickNearestYear(first.month, first.day, publish);
		if (picked === null) return null;
		startYear = picked;
	}

	let startHour: number;
	let startMinute: number;
	let startPrecision: Exclude<YanyunBoundPrecision, 'duration'>;
	if (first.anchor) {
		startHour = ANCHOR_START.hour;
		startMinute = ANCHOR_START.minute;
		startPrecision = 'anchor';
	} else if (first.hasTime) {
		startHour = first.hour;
		startMinute = first.minute;
		startPrecision = 'exact';
	} else {
		startHour = DEFAULT_START.hour;
		startMinute = DEFAULT_START.minute;
		startPrecision = 'date';
	}

	let endHour: number;
	let endMinute: number;
	let endPrecision: YanyunBoundPrecision;
	if (second.hasTime) {
		endHour = second.hour;
		endMinute = second.minute;
		endPrecision = 'exact';
	} else {
		endHour = DEFAULT_END.hour;
		endMinute = DEFAULT_END.minute;
		endPrecision = 'date';
	}

	const startEpochFor = (year: number) =>
		localToEpoch({ year, month: first.month, day: first.day, hour: startHour, minute: startMinute });

	// 结束年显式给出时，保证推断的开始年确实早于结束（容忍文章跨年后仍提旧年日期）。
	if (first.explicitYear === undefined && second.explicitYear !== undefined) {
		const endFixed = localToEpoch({
			year: second.explicitYear,
			month: second.month,
			day: second.day,
			hour: endHour,
			minute: endMinute,
		});
		if (endFixed === null) return null;
		for (let guard = 0; guard < 4; guard += 1) {
			const candidate = startEpochFor(startYear);
			if (candidate !== null && candidate < endFixed) break;
			startYear -= 1;
		}
	}

	const startMs = startEpochFor(startYear);
	if (startMs === null) return null;

	let endYear: number;
	if (second.explicitYear !== undefined) {
		endYear = second.explicitYear;
	} else if (second.relativeNextYear) {
		endYear = startYear + 1;
	} else {
		const picked = pickNearestYear(second.month, second.day, publish);
		if (picked === null) return null;
		endYear = picked;
	}
	const endEpochFor = (year: number) =>
		localToEpoch({ year, month: second.month, day: second.day, hour: endHour, minute: endMinute });
	if (second.explicitYear === undefined && !second.relativeNextYear) {
		for (let guard = 0; guard < 4; guard += 1) {
			const candidate = endEpochFor(endYear);
			if (candidate !== null && candidate > startMs) break;
			endYear += 1;
		}
	}
	const endMs = endEpochFor(endYear);
	if (endMs === null || endMs <= startMs) return null;
	return {
		startIndex: first.startIndex,
		endIndex: second.endIndex,
		startMs,
		endMs,
		start_time: formatEpoch(startMs),
		end_time: formatEpoch(endMs),
		startPrecision,
		endPrecision,
	};
};

/**
 * 纯函数：从一句话里解析第一个完整日期区间（两端都有日期），按发布日期推断缺省年份。
 * 支持：带/不带年份、跨年、次年、24:00→次日 00:00、版本更新后/维护后锚点、缺时刻的日期约定。
 * 只有一端日期/时刻的句子返回 null，不补另一端。
 */
export const parseYanyunRange = (text: string, publishDate: string): YanyunTimeRange | null => {
	const publish = parsePublishDate(publishDate);
	if (!publish) return null;
	const bounds = scanDateBounds(text);
	for (let index = 0; index + 1 < bounds.length; index += 1) {
		const first = bounds[index];
		const second = bounds[index + 1];
		const between = text.slice(first.endIndex, second.startIndex);
		if (!/^\s*(?:起)?\s*(?:至|到|~|～|—|–|-|－)\s*$/.test(between)) continue;
		const resolved = resolveRange(first, second, publish);
		if (resolved) {
			return {
				start_time: resolved.start_time,
				end_time: resolved.end_time,
				startPrecision: resolved.startPrecision,
				endPrecision: resolved.endPrecision,
			};
		}
	}
	return null;
};

// ---------------------------------------------------------------------------
// 语义筛选与标题抽取
// ---------------------------------------------------------------------------

const splitSentences = (text: string) =>
	text
		.split(/(?<=[。！？!?；;])/)
		.map((part) => part.trim())
		.filter(Boolean);

const isRejectedSentence = (sentence: string) => {
	// 维护窗口不是玩家活动；注意不能误伤「版本更新后 / 维护后至…活动开启」。
	if (/(?:进行|开展|实施|开始|预计)[^。；]{0,14}(?:不停服|停机|停服)?维护|维护(?:时间|窗口|期间)|停机维护|不停服维护/.test(sentence)) {
		return true;
	}
	if (/补发|封禁|封号|处罚名单|概率公示|问卷调查|报名开始时间|开试时间|开奖|抽奖报名/.test(sentence)) return true;
	// 线下实物周边上新不是游戏内活动日历。
	if (/本期新品|周边商城|旗舰店|度假区|生态旅游区|文旅|展会时间|展位号|CHINAJOY|线下活动|发布会/.test(sentence)) return true;
	return false;
};

const hasActivityCue = (text: string) =>
	/限时|开启|上线|上架|开放|返场|开张|售卖|销售|出售|可购|购得|购买|购入|兑换|领取|优惠|礼盒|礼包|奖励|活动|赛季|折扣|特惠|上新|登场|祈福|和鸣|奖池/.test(
		text,
	);

const stripLeadingConnectors = (value: string) =>
	value.replace(/^\s*(?:(?:同时|另外|并且|而且|因此|其中|即|且|届时)\s*[，,]?\s*|此外\s*[，,]\s*)+/, '').trim();

const finalizeTitle = (value: string) =>
	normalizeSpace(value)
		.replace(/^[\s·•●◆◇★☆※*]+/, '')
		.replace(/[\s，,。；;：:！!？?]+$/, '')
		.trim();

const cleanSubject = (raw: string) =>
	finalizeTitle(stripLeadingConnectors(normalizeSpace(raw)))
		.replace(/(?:亦|也|即|预计)$/, '')
		.trim();

/** 代词回指（这一外观/该套装/此礼盒…）不是可展示的商品名。 */
const PRONOUN_SUBJECT_RE =
	/^(?:这|此|该|本|上述|前述)(?:一|款|套|件|个)?(?:外观|套装|发型|坐骑|礼盒|礼包|武器|商品|时装|皮肤|配饰|宝匣|活动|赛季|优惠|价格)$/;
const isPronounSubject = (title: string) => PRONOUN_SUBJECT_RE.test(title.replace(/\s+/g, ''));

/** 正文里的商品/活动名：通常带【】/「」/《》，或至少含明确的产品/活动名词，排除代词和整句。 */
const isValidSubjectTitle = (title: string) => {
	if (title.length < 2 || title.length > 64) return false;
	if (/[，,。！？!?；;\n]/.test(title)) return false;
	if (isPronounSubject(title)) return false;
	if (/^(?:本期新品|新品|该套装|该外观|此外观|此优惠价?|优惠价|它|它们|其|以上|上述|相关内容|更多内容|后续|活动|礼包|外观|套装|商品|奖励|道具)$/.test(title)) {
		return false;
	}
	if (/^(?:游侠|玩家|我们|大家|诸位|各位)/.test(title)) return false;
	if (/(?:可前往|即可|届时|均会|额外累积)/.test(title)) return false;
	if (/[【「《][^】」》]+[】」》]/.test(title)) return true;
	return /活动|套装|发型|坐骑|武器|外观|礼包|战令|奇术|配饰|礼盒|商店|赛季|模式|地图|首领|侠迹|镇守|流派|和鸣|时装|皮肤|返场|优惠/.test(
		title,
	);
};

/** 取「…将于」之前的最后一个分句作为原始主语（尚未校验是否为有效商品/活动名）。 */
const rawSubjectBeforeYuJiang = (prefix: string) => {
	const match = prefix.match(/(?:^|[，,；;。！？!?])\s*([^，,。！？!?；;：:]{2,70}?)\s*将于\s*$/);
	if (!match) return '';
	return cleanSubject(match[1]);
};

/** 只接受「…将于」之前的最后一个分句作为有效主语。 */
const extractSubjectBeforeYuJiang = (prefix: string) => {
	const subject = rawSubjectBeforeYuJiang(prefix);
	return subject && isValidSubjectTitle(subject) ? subject : '';
};

const cleanPurchasedItem = (raw: string) => {
	let value = normalizeSpace(raw);
	// 去掉「原价400【长鸣珠】的」这类价格定语，保留真正的商品名。
	for (let guard = 0; guard < 3; guard += 1) {
		const next = value.replace(
			/^(?:(?:原价|优惠价|特价|售价|折扣价)?\s*\d+(?:\.\d+)?\s*(?:元|折|个)?\s*(?:【[^】]*】|「[^」]*」)?\s*的?)\s*/,
			'',
		);
		if (next === value) break;
		value = next;
	}
	return finalizeTitle(stripLeadingConnectors(value));
};

/** 从「购得礼包【望春休去】」「购买【栖光掠影·限定礼盒】」这类分句里取实际售卖物。 */
const extractPurchaseTitle = (clause: string) => {
	const purchaseRe = /(?:购得|购买|购入|兑换获得|兑换)([^，,。；;！!？?]{1,64})/g;
	let match: RegExpExecArray | null;
	while ((match = purchaseRe.exec(clause)) !== null) {
		const raw = match[1];
		if (!/【[^】]+】/.test(raw)) continue;
		const title = cleanPurchasedItem(raw);
		if (title && title.length <= 56 && /【[^】]+】/.test(title) && !/(?:月卡|充值|行为)/.test(title)) return title;
	}
	return '';
};

const usableSectionHeading = (heading: string, kind: YanyunTextBlock['headingKind']) => {
	const title = finalizeTitle(heading);
	if (title.length < 2 || title.length > 46) return '';
	if (/[，,。！？!?；;：:]/.test(title)) return '';
	if (/(?:预研|敬请|更多|详见|以下|如下|注意|温馨提示|此外|同时)/.test(title)) return '';
	if (kind === 'emphasis' && !/[【「《][^】」》]+[】」》]/.test(title)) return '';
	return title;
};

const ACTION_VERB_SOURCE =
	'将开启限时返场|将开启|将限时开启|将正式开启|将限时上线|将正式上线|将上线|将限时上架|将正式上架|将上架|将限时开放|将正式开放|将开放|将限时开张|将开张|将限时登场|将登场|将限时返场|将返场|即将开启|即将上线|正式开启|正式上线|限时开启|限时上线|限时上架|限时开放|限时开张|限时登场|限时返场';
const LEADING_ACTION_RE = new RegExp(`^(.{2,60}?)\\s*(${ACTION_VERB_SOURCE})(.*)$`);

/** 区间在前时，从区间后的分句找主语；找不到明确名字则宁可跳过。 */
const titleFromRangeFirstClause = (
	clause: string,
	heading: string,
	headingKind: YanyunTextBlock['headingKind'],
): string | null => {
	// 通用任务/养成说明，即使处在某个外观小节下也不应当作该外观的活动时间。
	if (/^游侠(?:可)?通过完成任务|^可通过完成任务|^游侠参与.{1,24}玩法可(?:获得|免费获得)|^游侠参与.{1,24}玩法/.test(clause)) {
		return null;
	}
	// 累充/月卡加赠说明是账号级促销规则，不是独立活动名；不能借用上一个商品小节标题。
	if (/额外累积|均会额外|^游侠购买(?:月卡|战令|充值)/.test(clause)) return null;

	// 【射虎南山】将作为返场战令外观限时上架 → 返场战令外观【射虎南山】
	const asMatch = clause.match(/^(.{2,60}?)\s*将作为\s*([^，。；]{1,24}?)\s*限时上架/);
	if (asMatch) {
		const subject = cleanSubject(asMatch[1]);
		const descriptor = finalizeTitle(asMatch[2]);
		const title = finalizeTitle(`${descriptor}${subject}`);
		if (subject && descriptor && isValidSubjectTitle(subject) && title.length <= 64) return title;
	}

	const actionMatch = clause.match(LEADING_ACTION_RE);
	if (actionMatch) {
		const subject = cleanSubject(actionMatch[1]);
		if (subject && isValidSubjectTitle(subject)) {
			const verb = actionMatch[2];
			const tail = actionMatch[3].trim();
			// 「和鸣·玉振扬音」将开启「黄钟发越」赛季 → 「和鸣·玉振扬音」·「黄钟发越」赛季
			if (/^将开启/.test(verb) && /^[「【《][^」】》]+[」】》]\s*赛季/.test(tail)) {
				const object = finalizeTitle(tail.split(/[，,。；;]/)[0] ?? '');
				if (object && object.length <= 24) return finalizeTitle(`${subject}·${object}`);
			}
			return subject;
		}
	}

	// 游侠前往活动「良辰共舞」，即可… → 活动「良辰共舞」
	const namedActivity = clause.match(/活动\s*([「【])\s*([^」】]{2,24}?)\s*([」】])/);
	if (namedActivity) {
		const title = finalizeTitle(`活动${namedActivity[1]}${namedActivity[2]}${namedActivity[3]}`);
		if (title.length <= 46) return title;
	}
	const purchased = extractPurchaseTitle(clause);
	if (purchased) return purchased;

	// 游侠可以在武备新演活动中… / 游侠前往「箬叶裁香」活动… → 保留真正的玩法活动名。
	// 只认游侠/玩家作主语的句子，避免把「此外观可前往聆音活动」误认成活动名。
	if (/^(?:游侠|玩家|在|参与|前往)/.test(clause)) {
		const activityBefore = clause.match(/(?:在|参与|前往|加入)\s*([^，,。；;！!？?]{2,24}?)\s*活动(?:中|内)?/);
		if (activityBefore) {
			const name = cleanSubject(activityBefore[1]);
			const sectionHeading = usableSectionHeading(heading, headingKind);
			if (sectionHeading && name && sectionHeading.includes(name.replace(/[「」【】]/g, ''))) return sectionHeading;
			const title = finalizeTitle(`${name}活动`);
			if (name && isValidSubjectTitle(title) && title.length <= 46) return title;
		}
	}

	const fallback = usableSectionHeading(heading, headingKind);
	// 纯「前往商店即可购得」但没有点名商品的分句，不能借用上方小节标题（例如活动小节后面接帽子返场）。
	if (fallback && /^游侠可?(?:前往|在)?「?商店」?[，,]?(?:即可|可|以).{0,40}(?:购得|购买|购入)/.test(clause) && !/[【「《]/.test(clause)) {
		return null;
	}
	return fallback || null;
};

const cleanYanyunArticleTitle = (articleTitle: string) => {
	let title = normalizeSpace(articleTitle);
	// 「12月25日丨清籁限定套装…」：去掉标题开头的日期栏目前缀，保留真正的活动名。
	title = title.replace(/^\s*\d{1,2}\s*月\s*\d{1,2}\s*[日号]\s*[丨｜|]\s*/, '');
	return finalizeTitle(title);
};

/** 文章级兜底仅用于：区间分句没有可取主语，但句中【名称】就是文章标题的核心对象（如【金滟玉团】）。 */
const titleFromArticleFallback = (sentence: string, articleTitle: string, isRangeFirst: boolean) => {
	if (!isRangeFirst) return null;
	const cleaned = cleanYanyunArticleTitle(articleTitle);
	if (!cleaned) return null;
	const tokens: string[] = [];
	for (const match of sentence.matchAll(/【([^】]{2,30})】|「([^」]{2,30})」|《([^》]{2,30})》/g)) {
		const token = match[1] ?? match[2] ?? match[3] ?? '';
		if (token) tokens.push(token);
	}
	if (!tokens.some((token) => articleTitle.includes(token))) return null;
	const firstClause = cleaned.split(/[，,]/)[0]?.trim() ?? '';
	if (firstClause && tokens.some((token) => firstClause.includes(token))) return firstClause;
	return cleaned.length <= 56 ? cleaned : null;
};

interface DerivedTitle {
	title: string;
}

const deriveRangeTitle = (
	sentence: string,
	range: ResolvedRangeInternal,
	heading: string,
	headingKind: YanyunTextBlock['headingKind'],
	articleTitle: string,
): string | null => {
	const prefix = sentence.slice(0, range.startIndex);
	const rawSubjectBefore = rawSubjectBeforeYuJiang(prefix);
	if (rawSubjectBefore) {
		if (isValidSubjectTitle(rawSubjectBefore)) return rawSubjectBefore;
		// 代词回指不是名字，但同小节明确标题时可以用小节名兜底。
		if (isPronounSubject(rawSubjectBefore)) {
			const fallback = usableSectionHeading(heading, headingKind);
			if (fallback) return fallback;
		}
		return null;
	}

	// 只有真正「区间开头」的分句才从区间后找主语；避免把别的从句硬套到区间上。
	const isRangeFirst =
		/^\s*(?:(?:同时|此外|另外|因此|其中|并且|即|在|自|从|于)?\s*[，,]?\s*)?(?:(?:活动|开启|返场|上架|优惠|举办|结束)?时间\s*[：:]\s*)?$/.test(
			prefix,
		);
	if (!isRangeFirst) return null;
	let after = sentence.slice(range.endIndex);
	after = after.replace(/^\s*(?:活动时间内|活动期间|期间内|期间|活动内|内|间)?\s*[，,：:]?\s*/, '').trim();
	if (!after) return null;
	const clauseTitle = titleFromRangeFirstClause(after, heading, headingKind);
	if (clauseTitle) return clauseTitle;
	return titleFromArticleFallback(sentence, articleTitle, true);
};

// ---------------------------------------------------------------------------
// 显式时长：X 将于 D 起限时 N 天(上架)
// ---------------------------------------------------------------------------

interface DurationResult {
	title: string;
	startMs: number;
	endMs: number;
	startPrecision: Exclude<YanyunBoundPrecision, 'duration'>;
	endPrecision: 'duration';
	days: number;
}

const findDurationMatches = (
	sentence: string,
	publish: { year: number; month: number; day: number },
	includeAnchoredStarts: boolean,
): DurationResult[] => {
	const results: DurationResult[] = [];
	for (const bound of scanDateBounds(sentence)) {
		const prefix = sentence.slice(0, bound.startIndex);
		const beforeMatch = prefix.match(/^(.*)将于\s*$/);
		if (!beforeMatch) continue;
		if (bound.anchor && !includeAnchoredStarts) continue;
		const rest = sentence.slice(bound.endIndex);
		const durationMatch = rest.match(/^\s*(?:起|后)?\s*限时\s*(?:上架\s*(\d+)\s*天|(\d+)\s*天\s*(?:上架|开放|销售|售卖)?)/);
		if (!durationMatch) continue;
		const days = Number(durationMatch[1] ?? durationMatch[2]);
		if (!Number.isInteger(days) || days < 1 || days > 3650) continue;
		const subject = extractSubjectBeforeYuJiang(`${beforeMatch[1]}将于`);
		if (!subject) continue;
		const start = resolveAnchoredDate(bound, publish);
		if (!start) continue;
		const endMs = start.startMs + days * DAY_MS;
		if (endMs <= start.startMs) continue;
		results.push({
			title: subject,
			startMs: start.startMs,
			endMs,
			startPrecision: start.startPrecision,
			endPrecision: 'duration',
			days,
		});
	}
	return results;
};

// ---------------------------------------------------------------------------
// 详情 -> 活动行
// ---------------------------------------------------------------------------

const fnv1a = (input: string) => {
	let hash = 0x811c9dc5;
	for (let index = 0; index < input.length; index += 1) {
		hash ^= input.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, '0');
};

const articleIdFromUrl = (linkUrl: string) => {
	const match = linkUrl.match(/(\d+)\.html(?:[?#]|$)/);
	return match ? match[1] : fnv1a(linkUrl);
};

const joinHeadingParts = (parts: string[]) => {
	let result = '';
	for (const part of parts) {
		if (!result) result = part;
		else if (/^[【「《]/.test(part) && /[^】」》]$/.test(result)) result += part;
		else result += ` ${part}`;
	}
	return result;
};

/**
 * 从已解析详情抽取活动。默认策略：两端完整优先；正文明确写出「版本更新后/维护后」按 05:00 锚点，
 * 明确写出「限时 N 天」按起点 + N×24h 推算终点，二者都在返回行里带 precision 字段供下游区分。
 */
export const extractYanyunActivitiesFromDetail = (
	detail: YanyunDetail,
	linkUrl: string,
	options: Partial<YanyunExtractOptions> = {},
): YanyunActivity[] => {
	// 小节级隔离：每节单独走同一套时间/标题引擎，图片只取本节内第一张可用图。
	// 同一小节产出多条时，图片只给第一条，避免把同一张图复制给多个活动。
	if (detail.sections && detail.sections.length > 0) {
		const activities: YanyunActivity[] = [];
		const seenIds = new Set<string>();
		for (const section of detail.sections) {
			const blocks: YanyunTextBlock[] = [];
			if (section.heading) {
				blocks.push({
					text: section.heading,
					heading: true,
					...(section.headingKind ? { headingKind: section.headingKind } : {}),
					tag: 'h3',
				});
			}
			blocks.push(...section.blocks);
			if (blocks.length === 0) continue;
			const sectionDetail: YanyunDetail = {
				...detail,
				banner: '',
				blocks,
				sections: undefined,
			};
			const sectionActivities = extractYanyunActivitiesFromDetail(sectionDetail, linkUrl, options);
			// 优先取证据句之前（含同块）的图片；没有时仅在图片较多或正文较长时回退到首图，
			// 避免把只有一句正文的短小节末尾的细线/分隔装饰图当 banner。
			let sectionBanner = '';
			if (sectionActivities.length > 0 && section.images.length > 0) {
				const evidenceIndex = section.blocks.findIndex((block) => block.text.includes(sectionActivities[0].evidence));
				const positions = section.imageTextIndexes ?? section.images.map(() => 0);
				let imageIndex = section.images.findIndex((_, index) => {
					const position = positions[index];
					if (position === undefined || evidenceIndex < 0) return true;
					return position <= evidenceIndex;
				});
				if (imageIndex < 0 && evidenceIndex >= 0 && (section.images.length > 1 || section.blocks.length > 2)) imageIndex = 0;
				if (imageIndex >= 0) sectionBanner = section.images[imageIndex];
			}
			sectionActivities.forEach((activity, index) => {
				if (seenIds.has(activity.id)) return;
				seenIds.add(activity.id);
				if (index > 0 || !sectionBanner) {
					const { banner: _banner, ...withoutBanner } = activity;
					activities.push(withoutBanner);
				} else {
					activities.push({ ...activity, banner: sectionBanner });
				}
			});
		}
		return activities;
	}

	const policy: YanyunExtractOptions = { ...DEFAULT_YANYUN_EXTRACT_OPTIONS, ...options };
	const publish = parsePublishDate(detail.publishDate);
	if (!publish) return [];
	const articleId = articleIdFromUrl(linkUrl);
	const activities: YanyunActivity[] = [];
	const seen = new Set<string>();

	let headingParts: string[] = [];
	let headingKind: YanyunTextBlock['headingKind'];
	let lastWasHeading = false;
	let heading = '';

	const addActivity = (
		title: string,
		range: { startMs: number; endMs: number; startPrecision: YanyunBoundPrecision; endPrecision: YanyunBoundPrecision },
		evidence: string,
	) => {
		const start_time = formatEpoch(range.startMs);
		const end_time = formatEpoch(range.endMs);
		const normalizedTitle = normalizeSpace(title).replace(/\s+/g, ' ').toLowerCase();
		const id = `yanyun_${articleId}_${fnv1a(`${normalizedTitle}|${start_time}|${end_time}`)}`;
		if (seen.has(id)) return;
		seen.add(id);
		const activity: YanyunActivity = {
			id,
			title,
			start_time,
			end_time,
			linkUrl,
			publishDate: detail.publishDate,
			articleTitle: detail.title,
			startPrecision: range.startPrecision,
			endPrecision: range.endPrecision,
			evidence,
		};
		if (detail.banner) activity.banner = detail.banner;
		activities.push(activity);
	};

	for (const block of detail.blocks) {
		if (block.heading) {
			const part = finalizeTitle(block.text);
			if (part) {
				if (lastWasHeading) headingParts.push(part);
				else headingParts = [part];
				heading = joinHeadingParts(headingParts);
				headingKind = headingKind === block.headingKind ? headingKind : block.headingKind;
				lastWasHeading = true;
			}
			continue;
		}
		lastWasHeading = false;
		for (const sentence of splitSentences(block.text)) {
			if (isRejectedSentence(sentence) || !hasActivityCue(sentence)) continue;
			const bounds = scanDateBounds(sentence);
			for (let index = 0; index + 1 < bounds.length; index += 1) {
				const first = bounds[index];
				const second = bounds[index + 1];
				const between = sentence.slice(first.endIndex, second.startIndex);
				if (!/^\s*(?:起)?\s*(?:至|到|~|～|—|–|-|－)\s*$/.test(between)) continue;
				const range = resolveRange(first, second, publish);
				if (!range) continue;
				if (range.startPrecision === 'anchor' && !policy.includeAnchoredStarts) continue;
				const title = deriveRangeTitle(sentence, range, heading, headingKind, detail.title);
				if (!title) continue;
				addActivity(
					title,
					{
						startMs: range.startMs,
						endMs: range.endMs,
						startPrecision: range.startPrecision,
						endPrecision: range.endPrecision,
					},
					sentence,
				);
			}
			if (policy.includeDurationStarts) {
				for (const duration of findDurationMatches(sentence, publish, policy.includeAnchoredStarts)) {
					addActivity(duration.title, duration, sentence);
				}
			}
		}
	}
	return activities;
};

/** 测试/离线复算用：直接从详情 HTML 抽取，不触发网络。 */
export const extractYanyunActivitiesFromHtml = (
	html: string,
	linkUrl: string,
	options: Partial<YanyunExtractOptions> = {},
): YanyunActivity[] => {
	const detail = parseYanyunDetail(html);
	return extractYanyunActivitiesFromDetail(detail, linkUrl, options);
};

// ---------------------------------------------------------------------------
// 线上抓取
// ---------------------------------------------------------------------------

const fetchHtml = async (url: string, timeoutMs: number): Promise<string> => {
	const response = await fetchUpstream(url, {
		method: 'GET',
		headers: {
			'User-Agent': USER_AGENT,
			Accept: 'text/html,application/xhtml+xml',
			'Accept-Language': 'zh-CN,zh;q=0.9',
		},
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (response.ok === false) {
		throw new Error(`Yanyun upstream request failed: ${response.status} (${url})`);
	}
	// 响应头没有 charset；站点实际为 UTF-8，显式解码避免运行时误判。
	return new TextDecoder('utf-8').decode(await response.arrayBuffer());
};

const listPageUrl = (page: number) =>
	page <= 1 ? YANYUN_OFFICIAL_LIST_URL : `${YANYUN_ORIGIN}/news/official/index_${page}.html`;

interface DatedListCandidate extends YanyunListItem {
	articleId: string;
}

/** 列表 M/D → 最近的过去/今天日期（站点列表倒序，12/31 在 1 月初属于上一年）。 */
const approximateListEpoch = (listDate: string, nowMs: number): number | null => {
	const match = listDate.match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/);
	if (!match) return null;
	const month = Number(match[1]);
	const day = Number(match[2]);
	const today = epochToLocal(nowMs);
	let year = today.year;
	if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
	const candidateDay = Date.UTC(year, month - 1, day);
	const todayDay = Date.UTC(today.year, today.month - 1, today.day);
	if (candidateDay > todayDay) year -= 1;
	if (!isValidCalendarDate(year, month, day)) return null;
	return Date.UTC(year, month - 1, day) - BEIJING_OFFSET_MS;
};

/**
 * 抓取并解析《燕云十六声》官网新闻区的活动/限时上架窗口。
 *
 * 策略（高精度优先、宁缺勿滥）：
 * - 只读中文 PC 官网 `/news/official/` 静态列表，最多 2 页，按列表发布日期只保留 now 往前 45 天内的候选；
 * - 详情最多 24 篇、并发 4，列表 10s / 详情 9s 超时；不抓 update 纯图公告，不做 OCR/LLM；
 * - 正文只提取两端完整且有明确活动/商品语义的区间；纯图/无区间/仅单一日期/相对日期/维护/补办/实物周边跳过；
 * - 日期无时刻：开始 05:00、结束 23:59（date）；版本更新后/维护后 05:00（anchor）；限时 N 天按天数推算（duration）；
 * - 只保留 end_time 晚于 now 的进行中/未开始活动，按开始时间稳定排序；0 条是合法的正常结果。
 */
export const getYanyunEventData = async (now: Date = new Date()): Promise<YanyunActivity[]> => {
	const nowMs = now.getTime();
	if (!Number.isFinite(nowMs)) throw new RangeError('Yanyun: invalid now');
	const today = epochToLocal(nowMs);
	const cutoffDayUtc =
		Date.UTC(today.year, today.month - 1, today.day) - YANYUN_FETCH_POLICY.lookbackDays * DAY_MS;
	const cutoffEpoch = cutoffDayUtc - BEIJING_OFFSET_MS;

	const candidates: DatedListCandidate[] = [];
	const seenUrls = new Set<string>();
	for (let page = 1; page <= YANYUN_FETCH_POLICY.maxListPages; page += 1) {
		const html = await fetchHtml(listPageUrl(page), YANYUN_FETCH_POLICY.listTimeoutMs);
		const items = parseYanyunListHtml(html);
		let reachedOlder = false;
		for (const item of items) {
			// 只接受官方新闻详情路径；外链、其它栏目一律不进详情批次。
			if (!/^https:\/\/www\.yysls\.cn\/news\/official\/\d{8}\/\d+_\d+\.html$/.test(item.url)) continue;
			const approxEpoch = approximateListEpoch(item.listDate, nowMs);
			if (approxEpoch === null) continue;
			if (approxEpoch < cutoffEpoch) {
				reachedOlder = true;
				break;
			}
			if (seenUrls.has(item.url)) continue;
			seenUrls.add(item.url);
			candidates.push({ ...item, articleId: articleIdFromUrl(item.url) });
		}
		if (reachedOlder || items.length < YANYUN_FETCH_POLICY.pageSize) break;
	}
	if (candidates.length === 0) return [];

	const { values } = await runBatch({
		items: candidates,
		concurrency: YANYUN_FETCH_POLICY.detailConcurrency,
		mapper: async (item) => {
			const html = await fetchHtml(item.url, YANYUN_FETCH_POLICY.detailTimeoutMs);
			return { item, detail: parseYanyunDetail(html) };
		},
		label: 'Yanyun',
		idOf: (item) => item.articleId,
	});

	const activities: YanyunActivity[] = [];
	const seenIds = new Set<string>();
	for (const { item, detail } of values) {
		for (const activity of extractYanyunActivitiesFromDetail(detail, item.url)) {
			if (seenIds.has(activity.id)) continue;
			const endParts = activity.end_time ? parseLocalTimeString(activity.end_time) : null;
			const endEpoch = endParts ? localToEpoch(endParts) : null;
			if (endEpoch === null || endEpoch <= nowMs) continue;
			seenIds.add(activity.id);
			activities.push(activity);
		}
	}
	activities.sort((left, right) => {
		if (left.start_time !== right.start_time) return left.start_time < right.start_time ? -1 : 1;
		if (left.end_time !== right.end_time) return String(left.end_time) < String(right.end_time) ? -1 : 1;
		if (left.title !== right.title) return left.title < right.title ? -1 : 1;
		return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
	});
	return activities;
};
