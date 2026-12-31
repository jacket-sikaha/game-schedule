/**
 * PCR 活动解析器：把 B 站官方动态（opus 正文）的自由文本整理成日历行。
 *
 * 纯函数，不依赖 Node 内置模块；Worker 只读取 KV 快照，这里只被刷新脚本与测试使用。
 * 规则与 `.research/pcr/scripts/analyze-year.mjs` 保持一致：
 * - 只输出「起止时间齐全」的区间（`M月D日 HH:mm~HH:mm` / `~M月D日 HH:mm`）；
 * - 「维护后 / 维护更新后 / 更新后」这类锚点从维护公告正文里的维护时间窗解析，
 *   解析不了就不猜、整条丢弃；
 * - 生日只保留标题形如「今天是/明天是…生日」且正文含「生日剧情观看期间」的条目，
 *   宽松关键词命中但不符合的（周年祝福、维护公告等）整条丢弃；
 * - 漫画（comic）不进日历。
 */

export const PCR_SNAPSHOT_KEY = 'pcr:v1:snapshot';
/** KV 快照 TTL：30 天。刷新失败时旧快照仍可兜底。 */
export const PCR_KV_TTL_SECONDS = 2592000;
/** 历史回填 / 输出窗口：90 天。 */
export const PCR_WINDOW_DAYS = 90;
export const PCR_SOURCE = 'bilibili-dynamic';
/** 单条 content 截断长度，控制快照与响应体积。 */
export const PCR_CONTENT_LIMIT = 1500;

export const pad = (n) => String(n).padStart(2, '0');

/** B 站 opus id 高 32 位是秒级时间戳（相对 1498838400 的偏移），无需调 detail 就能判断发布时间。 */
export const opusIdToTimestamp = (opusId) => Number(BigInt(String(opusId)) >> 32n) + 1498838400;

/** 北京时间字段（用 UTC getter 读，避免依赖运行环境时区）。 */
export const beijingParts = (ts) => {
	const d = new Date((ts + 28800) * 1000);
	return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

export const fmt = (y, m, d, h, mi) => `${y}-${pad(m)}-${pad(d)} ${pad(h)}:${pad(mi)}`;

export const titleOf = (content) => {
	const lines = String(content || '')
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	return (lines[0] || '').replace(/^#+\s*/, '').slice(0, 80);
};

// ---------------------------------------------------------------- 维护窗口

const MAINT_ANNOUNCEMENT =
	/维护时间[：:]\s*(?:(20\d{2})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：]\s*(\d{2})\s*[~～\-—–〜至到]\s*(?:(\d{1,2})\s*[:：]\s*(\d{2})|(待定))/;
const MAINT_PREVIEW =
	/预计于\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：]\s*(\d{2})\s*[~～\-—–〜至到]\s*(\d{1,2})\s*[:：]\s*(\d{2})/;
const HOTFIX_NOTICE = /(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：]\s*(\d{2})\s*线上更新公告/;
const HOTFIX_LIVE = /将于\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：]\s*(\d{2})\s*进行一次线上热更新/;

/**
 * 从帖子正文提取维护 / 热更时间窗。
 * @param {{ opusId: string, content?: string }[]} posts
 * @returns {{ win: Map<string, any>, maint: Map<string, { start: string, end: string | null, pending: boolean, src: string, sources: string[] }>, hot: Map<string, { start: string }> }}
 */
export function buildMaintWindows(posts) {
	const win = new Map();
	const addWin = (m, d, entry, src) => {
		const key = `${pad(m)}-${pad(d)}`;
		if (!win.has(key)) win.set(key, { key, sources: [], entries: [] });
		const w = win.get(key);
		if (!w.sources.includes(src)) w.sources.push(src);
		w.entries.push({ src, ...entry });
	};
	for (const post of posts || []) {
		const c = String(post?.content || '');
		if (!c) continue;
		const opusId = String(post.opusId ?? '');
		let m = MAINT_ANNOUNCEMENT.exec(c);
		if (m) {
			addWin(
				+m[2],
				+m[3],
				{
					kind: 'announcement',
					start: `${pad(+m[4])}:${m[5]}`,
					end: m[6] ? `${pad(+m[6])}:${m[7]}` : null,
					pending: !m[6],
					id: opusId,
				},
				'announcement',
			);
			continue;
		}
		m = MAINT_PREVIEW.exec(c);
		if (m) {
			addWin(
				+m[1],
				+m[2],
				{
					kind: 'preview',
					start: `${pad(+m[3])}:${m[4]}`,
					end: `${pad(+m[5])}:${m[6]}`,
					pending: false,
					id: opusId,
				},
				'preview',
			);
			continue;
		}
		const q = HOTFIX_NOTICE.exec(c) || HOTFIX_LIVE.exec(c);
		if (q) {
			addWin(
				+q[1],
				+q[2],
				{ kind: 'hotfix', start: `${pad(+q[3])}:${q[4]}`, end: null, pending: false, id: opusId },
				'hotfix',
			);
		}
	}
	const maint = new Map();
	const hot = new Map();
	for (const w of win.values()) {
		const a = w.entries.find((e) => e.src === 'announcement') || w.entries.find((e) => e.src === 'preview');
		if (a) maint.set(w.key, { start: a.start, end: a.end, pending: a.pending, src: a.src, sources: w.sources });
		const h = w.entries.find((e) => e.src === 'hotfix');
		if (h) hot.set(w.key, { start: h.start });
	}
	return { win, maint, hot };
}

// ---------------------------------------------------------------- 时间扫描

const CN_DATE = /(?:(20\d{2})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/y;
const SLASH_DATE = /(?:(20\d{2})\s*\/\s*)?(\d{1,2})\s*\/\s*(\d{1,2})(?!\d)/y;
const TIME_RE = /\s*(\d{1,2})\s*[:：]\s*(\d{2})/y;
const RANGE_SEP = /\s*(?:[~～\-—–〜]|至|到)\s*/y;
const AFTER_TIME = /^\s*(?:[（(][^）)]{0,14}[）)])?\s*(\d{1,2})\s*[:：]\s*(\d{2})/;
const AFTER_ANCHOR =
	/^\s*(?:[（(][^）)]{0,14}[）)])?\s*(维护更新后|维护结束后|维护完成后|维护后|更新结束后|更新结束|更新后)/;

const matchAt = (re, s, pos) => {
	re.lastIndex = pos;
	const m = re.exec(s);
	return m ? { m, end: re.lastIndex } : null;
};

function readDate(s, pos) {
	let m = matchAt(CN_DATE, s, pos);
	let year;
	let month;
	let day;
	if (m) {
		year = m.m[1] ? +m.m[1] : undefined;
		month = +m.m[2];
		day = +m.m[3];
	} else {
		m = matchAt(SLASH_DATE, s, pos);
		if (!m) return null;
		year = m.m[1] ? +m.m[1] : undefined;
		month = +m.m[2];
		day = +m.m[3];
	}
	if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return null;
	const tok = { year, month, day, time: null, anchor: null, start: pos, end: m.end };
	const after = s.slice(m.end, m.end + 18);
	const timeM = AFTER_TIME.exec(after);
	const anchorM = AFTER_ANCHOR.exec(after);
	if (timeM) {
		tok.time = { hour: +timeM[1], minute: +timeM[2] };
		tok.end = m.end + timeM[0].length;
	} else if (anchorM) {
		tok.anchor = anchorM[1];
		tok.end = m.end + anchorM[0].length;
	}
	tok.raw = s.slice(tok.start, tok.end).trim();
	return tok;
}

/**
 * 扫描正文里的日期 / 区间 / 锚点。
 * @param {string} s
 * @returns {{ ranges: any[], singles: any[], anchors: any[] }}
 */
export function scanTimes(s) {
	const text = String(s || '');
	const ranges = [];
	const singles = [];
	const anchors = [];
	let pos = 0;
	while (pos < text.length) {
		const d = readDate(text, pos);
		if (!d) {
			pos += 1;
			continue;
		}
		const sep = matchAt(RANGE_SEP, text, d.end);
		if (sep) {
			const d2 = readDate(text, sep.end);
			if (d2) {
				ranges.push({ start: d, end: d2, raw: text.slice(d.start, d2.end).trim() });
				pos = d2.end;
				continue;
			}
			if (d.time) {
				const t2 = matchAt(TIME_RE, text, sep.end);
				if (t2) {
					const endTok = {
						...d,
						time: { hour: +t2.m[1], minute: +t2.m[2] },
						start: sep.end,
						end: t2.end,
						raw: text.slice(sep.end, t2.end).trim(),
					};
					ranges.push({
						start: d,
						end: endTok,
						raw: text.slice(d.start, t2.end).trim(),
						sameDayEnd: true,
					});
					pos = t2.end;
					continue;
				}
			}
		}
		if (d.anchor) anchors.push(d);
		else singles.push(d);
		pos = d.end;
	}
	return { ranges, singles, anchors };
}

// ---------------------------------------------------------------- 分类

/** 宽松分类（与全年分析脚本一致；生日 / 漫画是否保留由 mapPcrPosts 再按严格规则过滤）。 */
export function classify(text) {
	if (/生日/.test(text)) return 'birthday';
	if (/漫画/.test(text)) return 'comic';
	if (/周边|手办|预售|开售|延期|快闪|旗舰店/.test(text)) return 'goods';
	if (/维护公告|强制更新|版本更新|例行维护|更新维护|停机维护|线上更新公告/.test(text)) return 'maintenance';
	if (/扭蛋|卡池|转蛋/.test(text)) return 'gacha';
	if (/活动|团队战|公会战|竞技场|登录奖励|嘉年华|庆典|开展/.test(text)) return 'event';
	if (/装备|更新|追加|新增/.test(text)) return 'update';
	return 'other';
}

/** 生日角色的「生日剧情观看期间」才是活动；周年祝福、维护公告等误归不算。 */
export function isBirthdayEvent(title, content) {
	return /^(今天是|明天是).*生日/.test(String(title || '')) && String(content || '').includes('生日剧情观看期间');
}

/**
 * 锚点时刻：维护窗取维护结束时间（end），热更窗取热更开始时间（start）。
 * 维护窗结束时间待定（pending，end === null）时返回 null：视为未解析，不猜测。
 * @returns {{ hour: number, minute: number } | null}
 */
const anchorClock = (k, maint, hot) => {
	const m = maint.get(k);
	const clock = m ? m.end : hot.get(k)?.start;
	if (!clock) return null;
	return { hour: +clock.slice(0, 2), minute: +clock.slice(3, 5) };
};

/**
 * 把一篇文章的 ranges 解析成时间行（全部 ranges，不只第一段）。
 * @returns {{ start_time: string, end_time: string, precision: 'exact' | 'anchor' | 'date', range: string, anchorStart: { key: string, resolved: boolean, raw: string } | null, index: number }[]}
 */
function extractRanges(content, pubTs, maint, hot) {
	const { ranges } = scanTimes(content);
	if (!ranges.length) return [];
	const pub = beijingParts(pubTs);
	const pubY = pub.year;
	const pubM = pub.month;
	const yearFor = (tok) => (tok.year != null ? tok.year : tok.month + 2 <= pubM ? pubY + 1 : pubY);
	const out = [];
	for (let index = 0; index < ranges.length; index += 1) {
		const r = ranges[index];
		const ys = yearFor(r.start);
		let endYear = r.end.year ?? ys;
		if (
			r.end.year == null &&
			!r.sameDayEnd &&
			(r.end.month < r.start.month || (r.end.month === r.start.month && r.end.day < r.start.day))
		) {
			endYear = ys + 1;
		}
		let sPrec = 'date';
		let sTime = fmt(ys, r.start.month, r.start.day, 5, 0);
		let anchorStart = null;
		if (r.start.time) {
			sPrec = 'exact';
			sTime = fmt(ys, r.start.month, r.start.day, r.start.time.hour, r.start.time.minute);
		} else if (r.start.anchor) {
			sPrec = 'anchor';
			const k = `${pad(r.start.month)}-${pad(r.start.day)}`;
			const clock = anchorClock(k, maint, hot);
			sTime = clock
				? fmt(ys, r.start.month, r.start.day, clock.hour, clock.minute)
				: fmt(ys, r.start.month, r.start.day, 5, 0);
			anchorStart = { key: k, resolved: !!clock, raw: r.start.anchor };
		}
		let ePrec = 'date';
		let eTime = fmt(endYear, r.end.month, r.end.day, 23, 59);
		if (r.end.time) {
			ePrec = 'exact';
			eTime = fmt(endYear, r.end.month, r.end.day, r.end.time.hour, r.end.time.minute);
		} else if (r.end.anchor) {
			ePrec = 'anchor';
			const k = `${pad(r.end.month)}-${pad(r.end.day)}`;
			const clock = anchorClock(k, maint, hot);
			eTime = clock
				? fmt(endYear, r.end.month, r.end.day, clock.hour, clock.minute)
				: fmt(endYear, r.end.month, r.end.day, 5, 0);
		}
		const precision = sPrec === 'exact' && ePrec === 'exact' ? 'exact' : sPrec === 'anchor' || ePrec === 'anchor' ? 'anchor' : 'date';
		out.push({ start_time: sTime, end_time: eTime, precision, range: r.raw, anchorStart, index });
	}
	return out;
}

/**
 * 主入口：把 opus 帖子整理成 /pcr 的 data 数组。
 *
 * @param {{ opusId: string | number, content?: string, pubTs: number, banner?: string }[]} posts
 *        pubTs 为秒级时间戳。
 * @param {{ now?: number, windowDays?: number }} [options] now 为秒级时间戳，默认当前时间。
 */
export function mapPcrPosts(posts, options = {}) {
	const now = options.now ?? Math.floor(Date.now() / 1000);
	const windowDays = options.windowDays ?? PCR_WINDOW_DAYS;
	const since = now - windowDays * 86400;

	const seen = new Set();
	const inWindow = [];
	for (const post of posts || []) {
		if (!post || post.opusId == null) continue;
		const opusId = String(post.opusId);
		if (!/^\d+$/.test(opusId) || seen.has(opusId)) continue;
		const pubTs = Number(post.pubTs);
		if (!Number.isFinite(pubTs) || pubTs < since) continue;
		seen.add(opusId);
		inWindow.push({ ...post, opusId, pubTs, content: String(post.content || '') });
	}

	// 维护窗口必须基于窗口内全部帖子（包括随后被丢弃的误归生日帖 / 漫画帖）计算。
	const { maint, hot } = buildMaintWindows(inWindow);

	const items = [];
	for (const post of inWindow) {
		const content = post.content;
		const title = titleOf(content);
		const loose = classify(content);
		if (loose === 'comic') continue;
		if (loose === 'birthday' && !isBirthdayEvent(title, content)) continue;
		const category = loose === 'birthday' ? 'birthday' : loose;

		const ranges = extractRanges(content, post.pubTs, maint, hot);
		if (!ranges.length) continue;
		const banner = post.banner ? String(post.banner).replace(/^http:\/\//, 'https://') : undefined;
		for (const r of ranges) {
			if (!r.start_time || !r.end_time) continue;
			if (r.precision === 'anchor' && r.anchorStart && r.anchorStart.resolved === false) continue;
			items.push({
				id: ranges.length > 1 ? `${post.opusId}-${r.index}` : post.opusId,
				title,
				start_time: r.start_time,
				end_time: r.end_time,
				content: content.slice(0, PCR_CONTENT_LIMIT),
				linkUrl: `https://www.bilibili.com/opus/${post.opusId}`,
				range: r.range,
				precision: r.precision,
				category,
				source: PCR_SOURCE,
				...(banner ? { banner } : {}),
			});
		}
	}

	items.sort((a, b) => (a.start_time === b.start_time ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.start_time < b.start_time ? -1 : 1));
	return items;
}
