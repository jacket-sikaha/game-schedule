import { extractActivityRows, type IcsGameKey } from '@/ical/generator.mjs';

export type EventStatus = 'ongoing' | 'upcoming' | 'ended' | 'unknown';

export interface McpEvent {
	id: string | number;
	title: string;
	start_time: string;
	end_time?: string;
	status: EventStatus;
	banner?: string;
	linkUrl?: string;
	isEnd?: boolean;
	range?: string;
	content?: string;
	content_truncated?: boolean;
}

export interface BuildEventsOptions {
	game: IcsGameKey;
	payload: unknown;
	/** 毫秒时间戳；测试里注入固定时间。 */
	now?: number;
	from?: string;
	to?: string;
	status?: EventStatus;
	includeContent?: boolean;
}

export interface BuildEventsResult {
	/** 通过过滤、已按开始时间排序的事件。 */
	events: McpEvent[];
	/** 过滤前的有效事件数（有标题且有开始时间）。 */
	total: number;
}

/** 单条正文最多返回这么多字符，超出截断并标 content_truncated。 */
export const CONTENT_MAX_CHARS = 800;

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOCAL_TIME_PATTERN =
	/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const DATE_ONLY_PATTERN = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;

const localToUtcMs = (
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number,
): number | null => {
	if (
		month < 1 || month > 12 ||
		day < 1 || day > 31 ||
		hour > 23 || minute > 59 || second > 59
	) {
		return null;
	}
	const utc = Date.UTC(year, month - 1, day, hour, minute, second);
	const check = new Date(utc);
	// 拒绝 2025-02-30 这类会被 Date.UTC 进位的日期。
	if (
		check.getUTCFullYear() !== year ||
		check.getUTCMonth() !== month - 1 ||
		check.getUTCDate() !== day
	) {
		return null;
	}
	return utc - SHANGHAI_OFFSET_MS;
};

/**
 * 上游时间基本都是 Asia/Shanghai 的 `YYYY-MM-DD HH:mm[:ss]`，按 +08:00 解析；
 * 带时区的其它写法（如 ISO 8601）交给 Date.parse。解析失败返回 null。
 */
export const parseEventTime = (value: unknown): number | null => {
	if (typeof value !== 'string') return null;
	const text = value.trim();
	if (!text) return null;

	const match = LOCAL_TIME_PATTERN.exec(text);
	if (match) {
		return localToUtcMs(
			Number(match[1]),
			Number(match[2]),
			Number(match[3]),
			Number(match[4] ?? 0),
			Number(match[5] ?? 0),
			Number(match[6] ?? 0),
		);
	}

	const parsed = Date.parse(text);
	return Number.isNaN(parsed) ? null : parsed;
};

/**
 * 解析过滤边界：只写日期时，from 取当天 00:00:00，to 取当天 23:59:59.999（北京时间）。
 */
export const parseBoundary = (value: string, edge: 'from' | 'to'): number | null => {
	const text = String(value ?? '').trim();
	if (!text) return null;
	const dateOnly = DATE_ONLY_PATTERN.exec(text);
	if (dateOnly) {
		const startOfDay = localToUtcMs(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), 0, 0, 0);
		if (startOfDay === null) return null;
		return edge === 'to' ? startOfDay + DAY_MS - 1 : startOfDay;
	}
	return parseEventTime(text);
};

const ENTITY_MAP: Record<string, string> = {
	nbsp: ' ',
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
};

/** 正文来自公告 HTML 或纯文本：去掉标签、解常见实体、压空白，避免把 HTML 原样塞给模型。 */
export const toPlainText = (value: unknown): string | undefined => {
	if (typeof value !== 'string') return undefined;
	const text = value
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
		.replace(/<br\s*\/?>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
			const lower = code.toLowerCase();
			if (lower.startsWith('#')) {
				const point = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
				return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ' ';
			}
			return ENTITY_MAP[lower] ?? whole;
		})
		.replace(/\s+/g, ' ')
		.trim();
	return text || undefined;
};

const normalizeUrl = (value: unknown): string | undefined => {
	if (typeof value !== 'string' || !value) return undefined;
	return value.startsWith('//') ? `https:${value}` : value;
};

/** 上游没给 id 时的稳定 id：和 iCal 用同一个 FNV-1a 规则，不含随机数/时间戳。 */
const stableId = (gameKey: IcsGameKey, title: string): string => {
	const raw = `${gameKey}:${title.replace(/\s+/g, ' ').replace(/\u3000/g, ' ').trim().toLowerCase()}`;
	let hash = 0x811c9dc5;
	for (let index = 0; index < raw.length; index += 1) {
		hash ^= raw.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return `${gameKey}_${hash.toString(16).padStart(8, '0')}`;
};

export const buildEvents = ({
	game,
	payload,
	now = Date.now(),
	from,
	to,
	status,
	includeContent = false,
}: BuildEventsOptions): BuildEventsResult => {
	const fromMs = from === undefined ? null : parseBoundary(from, 'from');
	const toMs = to === undefined ? null : parseBoundary(to, 'to');
	const rows = extractActivityRows(payload);

	let total = 0;
	const events: McpEvent[] = [];

	for (const raw of rows) {
		if (!raw || typeof raw !== 'object') continue;
		const row = raw as Record<string, unknown>;
		const title = String(row.title ?? row.subtitle ?? row.name ?? '').trim();
		const rawStart = row.start_time ?? row.startTime;
		if (!title || rawStart === undefined || rawStart === null || String(rawStart).trim() === '') continue;

		const rawEnd = row.end_time ?? row.endTime;
		const hasEnd = rawEnd !== undefined && rawEnd !== null && String(rawEnd).trim() !== '';
		const startText = String(rawStart).trim();
		const endText = hasEnd ? String(rawEnd).trim() : undefined;
		const startMs = parseEventTime(startText);
		const endMs = endText === undefined ? null : parseEventTime(endText);

		let eventStatus: EventStatus;
		if (startMs === null) eventStatus = 'unknown';
		else if (endMs !== null && endMs <= now) eventStatus = 'ended';
		else if (startMs > now) eventStatus = 'upcoming';
		else eventStatus = 'ongoing';

		total += 1;

		if (status && eventStatus !== status) continue;
		if (fromMs !== null) {
			if (startMs === null) continue;
			// 区间重叠：结束时间不早于 from；没有结束时间的活动只看开始时间。
			if (endMs !== null ? endMs < fromMs : startMs < fromMs) continue;
		}
		if (toMs !== null) {
			if (startMs === null || startMs > toMs) continue;
		}

		const rawId = row.id ?? row.ann_id ?? row.activityId;
		const event: McpEvent = {
			id: rawId === undefined || rawId === null
				? stableId(game, title)
				: typeof rawId === 'number' ? rawId : String(rawId),
			title,
			start_time: startText,
			status: eventStatus,
		};
		if (endText !== undefined) event.end_time = endText;
		const banner = normalizeUrl(row.banner);
		if (banner) event.banner = banner;
		const linkUrl = normalizeUrl(row.linkUrl ?? row.url);
		if (linkUrl) event.linkUrl = linkUrl;
		if (typeof row.isEnd === 'boolean') event.isEnd = row.isEnd;
		if (typeof row.range === 'string' && row.range.trim()) event.range = row.range.trim();

		if (includeContent) {
			const content = toPlainText(row.content ?? row.description);
			if (content) {
				if (content.length > CONTENT_MAX_CHARS) {
					event.content = `${content.slice(0, CONTENT_MAX_CHARS)}…`;
					event.content_truncated = true;
				} else {
					event.content = content;
				}
			}
		}

		events.push(event);
	}

	events.sort((left, right) => {
		const leftMs = parseEventTime(left.start_time);
		const rightMs = parseEventTime(right.start_time);
		if (leftMs === null && rightMs === null) return 0;
		if (leftMs === null) return 1;
		if (rightMs === null) return -1;
		return leftMs - rightMs;
	});

	return { events, total };
};