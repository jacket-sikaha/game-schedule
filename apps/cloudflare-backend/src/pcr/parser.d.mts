export const PCR_SNAPSHOT_KEY: string;
export const PCR_KV_TTL_SECONDS: number;
export const PCR_WINDOW_DAYS: number;
export const PCR_SOURCE: string;
export const PCR_CONTENT_LIMIT: number;

export type PcrCategory = 'birthday' | 'comic' | 'goods' | 'maintenance' | 'gacha' | 'event' | 'update' | 'other';
export type PcrPrecision = 'exact' | 'anchor' | 'date';

export interface PcrPostInput {
	opusId: string | number;
	content?: string;
	/** 秒级时间戳 */
	pubTs: number;
	banner?: string;
}

export interface PcrClock {
	hour: number;
	minute: number;
}

export interface PcrTimeToken {
	year?: number;
	month: number;
	day: number;
	time: PcrClock | null;
	anchor: string | null;
	start: number;
	end: number;
	raw: string;
}

export interface PcrRangeToken {
	start: PcrTimeToken;
	end: PcrTimeToken;
	raw: string;
	sameDayEnd?: boolean;
}

export interface PcrScanResult {
	ranges: PcrRangeToken[];
	singles: PcrTimeToken[];
	anchors: PcrTimeToken[];
}

export interface PcrMaintWindow {
	start: string;
	end: string | null;
	pending: boolean;
	src: string;
	sources: string[];
}

export interface PcrHotWindow {
	start: string;
}

export interface PcrMaintWindows {
	win: Map<string, { key: string; sources: string[]; entries: any[] }>;
	maint: Map<string, PcrMaintWindow>;
	hot: Map<string, PcrHotWindow>;
}

export interface PcrCalendarItem {
	id: string;
	title: string;
	start_time: string;
	end_time: string;
	content: string;
	linkUrl: string;
	range: string;
	precision: PcrPrecision;
	category: Exclude<PcrCategory, 'comic'>;
	source: string;
	banner?: string;
}

export interface PcrMapOptions {
	/** 秒级时间戳，默认当前时间。 */
	now?: number;
	windowDays?: number;
}

export const pad: (n: number) => string;
export function opusIdToTimestamp(opusId: string | number): number;
export function beijingParts(ts: number): { year: number; month: number; day: number };
export function fmt(y: number, m: number, d: number, h: number, mi: number): string;
export function titleOf(content: string): string;
export function buildMaintWindows(posts: Pick<PcrPostInput, 'opusId' | 'content'>[]): PcrMaintWindows;
export function scanTimes(text: string): PcrScanResult;
export function classify(text: string): PcrCategory;
export function isBirthdayEvent(title: string, content: string): boolean;
export function mapPcrPosts(posts: PcrPostInput[], options?: PcrMapOptions): PcrCalendarItem[];
