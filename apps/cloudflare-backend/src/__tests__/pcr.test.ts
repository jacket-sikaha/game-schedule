import { describe, expect, it, vi } from 'vitest';
import {
	PCR_CONTENT_LIMIT,
	PCR_KV_TTL_SECONDS,
	PCR_SNAPSHOT_KEY,
	PCR_SOURCE,
	PCR_WINDOW_DAYS,
	beijingParts,
	buildMaintWindows,
	classify,
	fmt,
	isBirthdayEvent,
	mapPcrPosts,
	opusIdToTimestamp,
	pad,
	scanTimes,
	titleOf,
} from '../pcr/parser.mjs';
import { PCR_RESPONSE_WINDOW_DAYS, filterRecentPcrItems, getPcrResponse, parseBeijingTime } from '../pcr/index';
import type { PcrEnv } from '../pcr/index';

const utc = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const post = (opusId: string | number, content: string, pubTs: number, banner?: string) => ({
	opusId,
	content,
	pubTs,
	...(banner ? { banner } : {}),
});

describe('PCR 解析器：常量与工具函数', () => {
	it('导出固定的快照 key、TTL、窗口、来源与截断长度', () => {
		expect(PCR_SNAPSHOT_KEY).toBe('pcr:v1:snapshot');
		expect(PCR_KV_TTL_SECONDS).toBe(2592000);
		expect(PCR_WINDOW_DAYS).toBe(90);
		expect(PCR_SOURCE).toBe('bilibili-dynamic');
		expect(PCR_CONTENT_LIMIT).toBe(1500);
	});

	it('从 opusId 还原秒级发布时间戳', () => {
		expect(opusIdToTimestamp('0')).toBe(1498838400);
		expect(opusIdToTimestamp('1287418167178559490')).toBe(1798588800);
		expect(opusIdToTimestamp('1285655512575115289')).toBe(1798178400);
		expect(opusIdToTimestamp('1218087087036694566')).toBe(1782446400);
		expect(opusIdToTimestamp('1287302200845926400')).toBe(1798561800);
	});

	it('按北京时间取年月日', () => {
		expect(beijingParts(1798588800)).toEqual({ year: 2026, month: 12, day: 30 });
		expect(beijingParts(utc('2026-12-31T16:30:00Z'))).toEqual({ year: 2027, month: 1, day: 1 });
	});

	it('格式化日期时间并补零', () => {
		expect(pad(5)).toBe('05');
		expect(pad(12)).toBe('12');
		expect(fmt(2026, 1, 2, 5, 0)).toBe('2026-01-02 05:00');
	});

	it('取正文第一行作为标题并去掉 markdown 标题符号', () => {
		expect(titleOf('  ###   活动预告  \n内容')).toBe('活动预告');
		expect(titleOf('\n\n## 维护公告\n正文第一行')).toBe('维护公告');
		expect(titleOf('')).toBe('');
		expect(titleOf(`${'标'.repeat(100)}\n正文`)).toHaveLength(80);
	});
});

describe('PCR 解析器：scanTimes', () => {
	it('解析同日时间段', () => {
		const result = scanTimes('可购买期间 12月30日 05:00~18:00 结束');

		expect(result.ranges).toHaveLength(1);
		expect(result.ranges[0]).toMatchObject({
			raw: '12月30日 05:00~18:00',
			sameDayEnd: true,
			start: { year: undefined, month: 12, day: 30, time: { hour: 5, minute: 0 }, anchor: null },
			end: { month: 12, day: 30, time: { hour: 18, minute: 0 } },
		});
		expect(result.singles).toEqual([]);
		expect(result.anchors).toEqual([]);
	});

	it('解析带星期括注的跨日时间段', () => {
		const result = scanTimes('12月30日（周三）05:00~12月31日 04:59');

		expect(result.ranges).toHaveLength(1);
		expect(result.ranges[0]).toMatchObject({
			raw: '12月30日（周三）05:00~12月31日 04:59',
			start: { month: 12, day: 30, time: { hour: 5, minute: 0 } },
			end: { month: 12, day: 31, time: { hour: 4, minute: 59 } },
		});
	});

	it('解析起点带维护锚点的区间', () => {
		const result = scanTimes('12月30日（周三）维护后~1月5日 04:59');

		expect(result.ranges).toHaveLength(1);
		expect(result.ranges[0]).toMatchObject({
			raw: '12月30日（周三）维护后~1月5日 04:59',
			start: { month: 12, day: 30, time: null, anchor: '维护后' },
			end: { month: 1, day: 5, time: { hour: 4, minute: 59 } },
		});
	});

	it('支持“至”作为区间分隔符', () => {
		const result = scanTimes('12月30日 05:00至12月31日 04:59');

		expect(result.ranges).toHaveLength(1);
		expect(result.ranges[0].raw).toBe('12月30日 05:00至12月31日 04:59');
		expect(result.ranges[0].end.time).toEqual({ hour: 4, minute: 59 });
	});

	it('支持带显式年份的斜杠日期和锚点', () => {
		const result = scanTimes('2026/12/30 维护后~2027/1/14 23:59');

		expect(result.ranges).toHaveLength(1);
		expect(result.ranges[0]).toMatchObject({
			raw: '2026/12/30 维护后~2027/1/14 23:59',
			start: { year: 2026, month: 12, day: 30, time: null, anchor: '维护后' },
			end: { year: 2027, month: 1, day: 14, time: { hour: 23, minute: 59 } },
		});
	});

	it('不支持横杠日期格式', () => {
		expect(scanTimes('2026-12-30 05:00~2026-12-31 04:59')).toEqual({
			ranges: [],
			singles: [],
			anchors: [],
		});
	});

	it('把无区间的单个日期时间放进 singles', () => {
		const result = scanTimes('活动开启\n12月30日 05:00 开启');

		expect(result.ranges).toEqual([]);
		expect(result.anchors).toEqual([]);
		expect(result.singles).toHaveLength(1);
		expect(result.singles[0]).toMatchObject({
			raw: '12月30日 05:00',
			time: { hour: 5, minute: 0 },
			anchor: null,
		});
	});

	it('把无区间的单个锚点放进 anchors', () => {
		const result = scanTimes('活动开启\n12月30日维护后 开启');

		expect(result.ranges).toEqual([]);
		expect(result.singles).toEqual([]);
		expect(result.anchors).toHaveLength(1);
		expect(result.anchors[0]).toMatchObject({
			raw: '12月30日维护后',
			anchor: '维护后',
			time: null,
		});
	});

	it('丢弃非法月日', () => {
		expect(scanTimes('13月40日 05:00~14月50日 04:59')).toEqual({
			ranges: [],
			singles: [],
			anchors: [],
		});
	});

	it('支持“号”日期和全角冒号', () => {
		const result = scanTimes('12月30号 5：00~12月31号 4：59');

		expect(result.ranges).toHaveLength(1);
		expect(result.ranges[0]).toMatchObject({
			raw: '12月30号 5：00~12月31号 4：59',
			start: { month: 12, day: 30, time: { hour: 5, minute: 0 } },
			end: { month: 12, day: 31, time: { hour: 4, minute: 59 } },
		});
	});

	it('把线上更新公告的日期时间识别为单日期', () => {
		const result = scanTimes('6月12日 14:00 线上更新公告\n本次更新将修复若干问题');

		expect(result.ranges).toEqual([]);
		expect(result.anchors).toEqual([]);
		expect(result.singles).toHaveLength(1);
		expect(result.singles[0]).toMatchObject({
			raw: '6月12日 14:00',
			time: { hour: 14, minute: 0 },
		});
	});
});

describe('PCR 解析器：buildMaintWindows', () => {
	it('解析维护公告的起止时间', () => {
		const { win, maint, hot } = buildMaintWindows([
			{
				opusId: '1001',
				content: '1月29日例行维护公告\n维护时间：\n2026年1月29日9:00~18:00（预计）',
			},
		]);

		expect(maint.get('01-29')).toEqual({
			start: '09:00',
			end: '18:00',
			pending: false,
			src: 'announcement',
			sources: ['announcement'],
		});
		expect(hot.size).toBe(0);
		expect(win.get('01-29')).toEqual({
			key: '01-29',
			sources: ['announcement'],
			entries: [
				{
					src: 'announcement',
					kind: 'announcement',
					start: '09:00',
					end: '18:00',
					pending: false,
					id: '1001',
				},
			],
		});
	});

	it('维护结束时间待定时标记 pending 且 end 为 null', () => {
		const { maint, win } = buildMaintWindows([
			{ opusId: '1002', content: '维护时间：\n2026年1月29日9:00~待定' },
		]);

		expect(maint.get('01-29')).toEqual({
			start: '09:00',
			end: null,
			pending: true,
			src: 'announcement',
			sources: ['announcement'],
		});
		expect(win.get('01-29')?.entries[0]).toMatchObject({
			kind: 'announcement',
			start: '09:00',
			end: null,
			pending: true,
		});
	});

	it('解析维护预告时间窗', () => {
		const { maint } = buildMaintWindows([
			{ opusId: '1003', content: '预计于 1月8日 9:00~12:00 进行停机维护' },
		]);

		expect(maint.get('01-08')).toEqual({
			start: '09:00',
			end: '12:00',
			pending: false,
			src: 'preview',
			sources: ['preview'],
		});
	});

	it('解析线上更新公告与线上热更新为 hot 窗口', () => {
		const notice = buildMaintWindows([
			{ opusId: '1004', content: '6月12日 14:00 线上更新公告\n本次更新将修复若干问题' },
		]);
		expect(notice.hot.get('06-12')).toEqual({ start: '14:00' });
		expect(notice.maint.size).toBe(0);
		expect(notice.win.get('06-12')?.entries[0]).toMatchObject({
			src: 'hotfix',
			kind: 'hotfix',
			start: '14:00',
			end: null,
			pending: false,
			id: '1004',
		});

		const live = buildMaintWindows([
			{ opusId: '1005', content: '将于2月3日14:00进行一次线上热更新' },
		]);
		expect(live.hot.get('02-03')).toEqual({ start: '14:00' });
	});

	it('同日同时有预告和公告时以公告为准并记录全部来源', () => {
		const { maint, win } = buildMaintWindows([
			{ opusId: '1006', content: '预计于 3月5日 9:00~12:00 进行停机维护' },
			{ opusId: '1007', content: '3月5日例行维护公告\n维护时间：3月5日 10:00~16:00' },
		]);

		expect(maint.get('03-05')).toEqual({
			start: '10:00',
			end: '16:00',
			pending: false,
			src: 'announcement',
			sources: ['preview', 'announcement'],
		});
		expect(win.get('03-05')?.entries).toHaveLength(2);
	});

	it('同日多条公告保留首条公告时间、全部条目并去重来源', () => {
		const { maint, win } = buildMaintWindows([
			{ opusId: '1008', content: '3月5日例行维护公告\n维护时间：3月5日 10:00~16:00' },
			{ opusId: '1009', content: '3月5日维护公告\n维护时间：3月5日 11:00~17:00' },
		]);

		expect(maint.get('03-05')).toMatchObject({ start: '10:00', end: '16:00' });
		expect(win.get('03-05')?.sources).toEqual(['announcement']);
		expect(win.get('03-05')?.entries.map((entry: any) => entry.id)).toEqual(['1008', '1009']);
	});

	it('空帖子列表返回空 Map', () => {
		const { win, maint, hot } = buildMaintWindows([]);

		expect(win.size).toBe(0);
		expect(maint.size).toBe(0);
		expect(hot.size).toBe(0);
	});
});

describe('PCR 解析器：分类与生日严格规则', () => {
	it('按固定优先级做宽松分类', () => {
		expect(classify('今天是角色生日')).toBe('birthday');
		expect(classify('四格漫画更新')).toBe('comic');
		expect(classify('周边手办预售')).toBe('goods');
		expect(classify('线上更新公告')).toBe('maintenance');
		expect(classify('限定扭蛋')).toBe('gacha');
		expect(classify('团队战开展')).toBe('event');
		expect(classify('装备追加')).toBe('update');
		expect(classify('敬请期待')).toBe('other');
		expect(classify('生日维护公告')).toBe('birthday');
		expect(classify('漫画生日公告')).toBe('birthday');
	});

	it('只有标题为今天/明天生日且正文含生日剧情观看期间才通过严格规则', () => {
		const viewing = '■ 生日剧情观看期间\n12月30日 05:00~12月31日 04:59';

		expect(
			isBirthdayEvent('今天是《公主连结Re:Dive》中的角色——雪乃的生日！', viewing),
		).toBe(true);
		expect(isBirthdayEvent('明天是雪乃的生日！', viewing)).toBe(true);
		expect(isBirthdayEvent('今天是雪乃的生日！', '■ 观看赠礼\n雪乃的记忆碎片')).toBe(false);
		expect(isBirthdayEvent('bilibili 17周年生日快乐！', viewing)).toBe(false);
	});

	it('保留符合严格规则的生日活动并输出完整日历行', () => {
		const content = [
			'今天是《公主连结Re:Dive》中的角色——雪乃（CV：天野聪美）的生日！',
			'与雪乃一同在「现实世界」中度过美好的时光吧~🎂',
			'',
			'■ 生日剧情观看期间',
			'12月30日 05:00~12月31日 04:59',
			'',
			'■ 观看赠礼',
			'「雪乃的记忆碎片」×10',
		].join('\n');
		const banner = 'http://i0.hdslb.com/bfs/new_dyn/9233fca80f7e220c07dae047038c80fe353840826.png';

		const rows = mapPcrPosts(
			[post('1287418167178559490', content, 1798588800, banner)],
			{ now: 1798700000 },
		);

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: '1287418167178559490',
			title: '今天是《公主连结Re:Dive》中的角色——雪乃（CV：天野聪美）的生日！',
			start_time: '2026-12-30 05:00',
			end_time: '2026-12-31 04:59',
			content,
			linkUrl: 'https://www.bilibili.com/opus/1287418167178559490',
			range: '12月30日 05:00~12月31日 04:59',
			precision: 'exact',
			category: 'birthday',
			source: 'bilibili-dynamic',
			banner: 'https://i0.hdslb.com/bfs/new_dyn/9233fca80f7e220c07dae047038c80fe353840826.png',
		});
	});

	const misclassifiedBirthdayPosts: Array<[string, string]> = [
		[
			'B 站周年祝福',
			'bilibili 17周年生日快乐！\n发放时间：2026年6月26日 12:00~2027年6月25日 23:59',
		],
		[
			'公测周年祝福',
			'#公主连结6周年#《公主连结Re:Dive》简体字版全平台公测6周年生日快乐！\n活动时间：6月20日 05:00~6月30日 04:59',
		],
		[
			'六周年庆典预告',
			'《公主连结Re:Dive》即将迎来六周年生日！\n庆典时间：6月20日 05:00~6月30日 04:59',
		],
		[
			'生日剧情演出更新',
			'亲爱的各位骑士君：\n3月31日 05:00起，角色生日剧情演出形式将进行更新！\n更新时间：3月31日 05:00~4月1日 04:59',
		],
		[
			'维护公告提到生日剧情',
			'1月29日例行维护公告\n维护时间：\n2026年1月29日9:00~18:00（预计）\n本次更新后，剧情-特别剧情中的【生日剧情】将进行调整。',
		],
	];

	it.each(misclassifiedBirthdayPosts)('误归生日整帖丢弃：%s', (_name, content) => {
		expect(classify(content)).toBe('birthday');
		expect(isBirthdayEvent(titleOf(content), content)).toBe(false);
		expect(
			mapPcrPosts([post('9000000000000000190', content, 1782000000)], { now: 1782100000 }),
		).toEqual([]);
	});

	it('被丢弃的误归生日维护帖仍参与维护窗口计算', () => {
		const birthdayMaint = [
			'1月29日例行维护公告',
			'维护时间：',
			'2026年1月29日9:00~18:00（预计）',
			'本次更新后，剧情-特别剧情中的【生日剧情】将进行调整。',
		].join('\n');

		const rows = mapPcrPosts(
			[
				post('9000000000000000200', birthdayMaint, 1769600000),
				post('9000000000000000021', '活动开启\n1月29日维护后~2月5日 04:59\n活动', 1769650000),
			],
			{ now: 1770000000 },
		);

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: '9000000000000000021',
			title: '活动开启',
			start_time: '2026-01-29 18:00',
			end_time: '2026-02-05 04:59',
			precision: 'anchor',
			category: 'event',
		});
	});
});

describe('PCR 解析器：mapPcrPosts 过滤与窗口', () => {
	const content = '活动开启\n12月30日 05:00~12月31日 04:59';

	it('按注入的 now 计算 90 天窗口边界', () => {
		const now = 1798700000;
		const since = now - 90 * 86400;
		const posts = [
			post('9000000000000000001', content, since),
			post('9000000000000000002', content, since - 1),
		];

		expect(mapPcrPosts(posts, { now }).map((row) => row.id)).toEqual(['9000000000000000001']);
		expect(mapPcrPosts(posts, { now, windowDays: 1 })).toEqual([]);
		expect(mapPcrPosts(posts, { now: since - 1 }).map((row) => row.id)).toEqual([
			'9000000000000000001',
			'9000000000000000002',
		]);
	});

	it('未传 now 时使用当前时间', () => {
		const now = utc('2026-12-31T00:00:00Z');
		vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

		const rows = mapPcrPosts([
			post('9000000000000000003', content, utc('2026-12-25T00:00:00Z')),
		]);

		expect(rows).toHaveLength(1);
	});

	it('跳过非法 opusId、NaN pubTs、空 opusId，并对重复 opusId 先到先得', () => {
		const pubTs = utc('2026-12-25T00:00:00Z');
		const posts = [
			post('9000000000000000010', '活动开启\n12月30日 05:00~12月31日 04:59', pubTs),
			post('9000000000000000010', '重复标题\n12月30日 05:00~12月31日 04:59', pubTs),
			post('abc', content, pubTs),
			post('9000000000000000011', content, Number.NaN),
			{ opusId: null, content, pubTs },
		] as any[];

		const rows = mapPcrPosts(posts, { now: utc('2026-12-31T00:00:00Z') });

		expect(rows).toHaveLength(1);
		expect(rows[0].id).toBe('9000000000000000010');
		expect(rows[0].title).toBe('活动开启');
	});

	it('无日期、单日期、单独锚点、漫画与不完整区间不进入日历', () => {
		const pubTs = utc('2026-12-25T00:00:00Z');
		const posts = [
			post(
				'9000000000000000030',
				'12月30日例行维护公告\n维护时间：\n2026年12月30日9:00~18:00（预计）',
				pubTs,
			),
			post('9000000000000000031', '四格漫画更新\n12月30日 05:00~12月31日 04:59', pubTs),
			post('9000000000000000032', '活动预告\n敬请期待', pubTs),
			post('9000000000000000033', '活动开启\n12月30日 05:00 开启', pubTs),
			post('9000000000000000034', '活动开启\n12月30日维护后 开启', pubTs),
		];

		const rows = mapPcrPosts(posts, { now: utc('2026-12-31T00:00:00Z') });

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: '9000000000000000030',
			start_time: '2026-12-30 09:00',
			end_time: '2026-12-30 18:00',
			category: 'maintenance',
		});
	});
});

describe('PCR 解析器：mapPcrPosts 输出形状', () => {
	const content = '活动开启\n12月30日 05:00~12月31日 04:59';
	const pubTs = utc('2026-12-25T00:00:00Z');
	const now = utc('2026-12-31T00:00:00Z');

	it('输出固定字段且无 banner 时不包含 banner 键', () => {
		const rows = mapPcrPosts([post('9000000000000000100', content, pubTs)], { now });

		expect(rows).toHaveLength(1);
		expect(Object.keys(rows[0])).toEqual([
			'id',
			'title',
			'start_time',
			'end_time',
			'content',
			'linkUrl',
			'range',
			'precision',
			'category',
			'source',
		]);
		expect(rows[0]).toEqual({
			id: '9000000000000000100',
			title: '活动开启',
			start_time: '2026-12-30 05:00',
			end_time: '2026-12-31 04:59',
			content,
			linkUrl: 'https://www.bilibili.com/opus/9000000000000000100',
			range: '12月30日 05:00~12月31日 04:59',
			precision: 'exact',
			category: 'event',
			source: 'bilibili-dynamic',
		});
		expect('banner' in rows[0]).toBe(false);
	});

	it('有 banner 时追加 banner 字段并把 http 改成 https', () => {
		const rows = mapPcrPosts(
			[post('9000000000000000101', content, pubTs, 'http://i0.hdslb.com/a.png')],
			{ now },
		);

		expect(Object.keys(rows[0])).toEqual([
			'id',
			'title',
			'start_time',
			'end_time',
			'content',
			'linkUrl',
			'range',
			'precision',
			'category',
			'source',
			'banner',
		]);
		expect(rows[0].banner).toBe('https://i0.hdslb.com/a.png');
	});

	it('https 与协议相对 banner 保持原样', () => {
		const rows = mapPcrPosts(
			[
				post('9000000000000000102', content, pubTs, 'https://i0.hdslb.com/b.png'),
				post('9000000000000000103', content, pubTs, '//i0.hdslb.com/c.png'),
			],
			{ now },
		);
		const byId = new Map(rows.map((row) => [row.id, row]));

		expect(byId.get('9000000000000000102')?.banner).toBe('https://i0.hdslb.com/b.png');
		expect(byId.get('9000000000000000103')?.banner).toBe('//i0.hdslb.com/c.png');
	});

	it('content 截断到 1500 字符且不影响标题和 range', () => {
		const longContent = `${content}\n${'字'.repeat(2000)}`;
		const rows = mapPcrPosts([post('9000000000000000104', longContent, pubTs)], { now });

		expect(rows).toHaveLength(1);
		expect(rows[0].content).toHaveLength(1500);
		expect(rows[0].content).toBe(longContent.slice(0, 1500));
		expect(rows[0].title).toBe('活动开启');
		expect(rows[0].range).toBe('12月30日 05:00~12月31日 04:59');
	});

	it('按 start_time 升序、同时间按 id 字典序排序', () => {
		const rows = mapPcrPosts(
			[
				post('9000000000000000105', '活动开启\n12月31日 05:00~1月1日 04:59', pubTs),
				post('9000000000000000104', content, pubTs),
				post('9000000000000000103', content, pubTs),
			],
			{ now },
		);

		expect(rows.map((row) => row.id)).toEqual([
			'9000000000000000103',
			'9000000000000000104',
			'9000000000000000105',
		]);
	});
});

describe('PCR 解析器：多区间、锚点与跨年', () => {
	it('展开多条区间并为多区间条目追加 -index 后缀', () => {
		const maintContent = [
			'12月30日例行维护公告',
			'维护时间：',
			'2026年12月30日9:00~18:00（预计）',
		].join('\n');
		const giftContent = [
			'亲爱的各位骑士君：',
			'12月30日维护后，游戏内将限时推出「新春纪念 特别角色兑换券礼包」。',
			'■可购买期间',
			'2026/12/30 维护后~2027/1/14 23:59',
			'■「特别兑换券（限定 +）」角色兑换有效期',
			'2026/12/30 维护后～ 2027/1/23 23:59',
			'扭蛋',
		].join('\n');

		const rows = mapPcrPosts(
			[
				post('9000000000000000200', maintContent, 1798000000),
				post('1285655512575115289', giftContent, 1798178400),
			],
			{ now: 1798700000 },
		);

		expect(rows).toHaveLength(3);
		expect(rows[0]).toMatchObject({
			id: '9000000000000000200',
			title: '12月30日例行维护公告',
			start_time: '2026-12-30 09:00',
			end_time: '2026-12-30 18:00',
			range: '2026年12月30日9:00~18:00',
			precision: 'exact',
			category: 'maintenance',
		});
		expect(rows[1]).toMatchObject({
			id: '1285655512575115289-0',
			title: '亲爱的各位骑士君：',
			start_time: '2026-12-30 18:00',
			end_time: '2027-01-14 23:59',
			content: giftContent,
			linkUrl: 'https://www.bilibili.com/opus/1285655512575115289',
			range: '2026/12/30 维护后~2027/1/14 23:59',
			precision: 'anchor',
			category: 'gacha',
		});
		expect(rows[2]).toMatchObject({
			id: '1285655512575115289-1',
			start_time: '2026-12-30 18:00',
			end_time: '2027-01-23 23:59',
			range: '2026/12/30 维护后～ 2027/1/23 23:59',
			precision: 'anchor',
			category: 'gacha',
		});
	});

	it('起点锚点无窗口解析时整条丢弃', () => {
		const rows = mapPcrPosts(
			[post('9000000000000000210', '活动开启\n6月20日更新后~6月24日 04:59\n活动', 1750300000)],
			{ now: 1751000000 },
		);

		expect(rows).toEqual([]);
	});

	it('部分区间被丢弃时保留下标后缀', () => {
		const rows = mapPcrPosts(
			[
				post(
					'9000000000000000220',
					'活动开启\n6月20日更新后~6月24日 04:59\n6月25日 05:00~6月30日 04:59\n活动',
					1750300000,
				),
			],
			{ now: 1751000000 },
		);

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: '9000000000000000220-1',
			start_time: '2025-06-25 05:00',
			end_time: '2025-06-30 04:59',
			precision: 'exact',
			range: '6月25日 05:00~6月30日 04:59',
		});
	});

	it('更新后锚点在没有热更窗口时回退到维护窗口', () => {
		const rows = mapPcrPosts(
			[
				post(
					'9000000000000000201',
					'3月5日例行维护公告\n维护时间：3月5日 10:00~16:00',
					1741000000,
				),
				post(
					'9000000000000000202',
					'新功能追加\n3月5日更新后~3月10日 04:59\n更新',
					1741100000,
				),
			],
			{ now: 1742000000 },
		);
		const updateRow = rows.find((row) => row.id === '9000000000000000202');

		expect(updateRow).toMatchObject({
			start_time: '2025-03-05 16:00',
			end_time: '2025-03-10 04:59',
			precision: 'anchor',
			category: 'update',
		});
	});

	it('只有线上热更窗口时也能解析更新后锚点', () => {
		const rows = mapPcrPosts(
			[
				post(
					'9000000000000000203',
					'6月12日 14:00 线上更新公告\n将于6月12日14:00进行一次线上热更新',
					1749700000,
				),
				post('9000000000000000204', '活动\n6月12日更新后~6月16日 04:59\n活动', 1749700000),
			],
			{ now: 1750000000 },
		);

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: '9000000000000000204',
			start_time: '2025-06-12 14:00',
			end_time: '2025-06-16 04:59',
			precision: 'anchor',
			category: 'event',
		});
	});

	it('终点锚点从维护窗口解析结束时间', () => {
		const rows = mapPcrPosts(
			[
				post(
					'9000000000000000200',
					'12月30日例行维护公告\n维护时间：\n2026年12月30日9:00~18:00（预计）',
					1798000000,
				),
				post(
					'9000000000000000240',
					'活动开启\n12月28日 05:00~12月30日维护后',
					utc('2026-12-25T00:00:00Z'),
				),
			],
			{ now: utc('2026-12-31T00:00:00Z') },
		);
		const anchorEndRow = rows.find((row) => row.id === '9000000000000000240');

		expect(anchorEndRow).toMatchObject({
			start_time: '2026-12-28 05:00',
			end_time: '2026-12-30 18:00',
			precision: 'anchor',
		});
	});

	it('维护时间待定时不猜测锚点时间并丢弃条目', () => {
		const rows = mapPcrPosts(
			[
				post(
					'9000000000000000300',
					'1月29日例行维护公告\n维护时间：\n2026年1月29日9:00~待定',
					utc('2026-01-25T00:00:00Z'),
				),
				post(
					'9000000000000000301',
					'限时活动开启\n1月29日维护后~2月5日 04:59\n扭蛋',
					utc('2026-01-25T00:00:00Z'),
				),
			],
			{ now: utc('2026-01-28T00:00:00Z') },
		);

		expect(rows).toEqual([]);
	});

	it('未写年份跨年时按发布月份推断并给结束日期加一年', () => {
		const pubTs = utc('2026-12-25T00:00:00Z');
		const now = utc('2026-12-31T00:00:00Z');

		const nextYear = mapPcrPosts(
			[post('9000000000000000250', '活动开启\n1月5日 05:00~1月10日 04:59', pubTs)],
			{ now },
		);
		expect(nextYear[0]).toMatchObject({
			start_time: '2027-01-05 05:00',
			end_time: '2027-01-10 04:59',
		});

		const crossYear = mapPcrPosts(
			[post('9000000000000000251', '活动开启\n12月30日 05:00~1月5日 04:59', pubTs)],
			{ now },
		);
		expect(crossYear[0]).toMatchObject({
			start_time: '2026-12-30 05:00',
			end_time: '2027-01-05 04:59',
		});

		const march = mapPcrPosts(
			[
				post(
					'9000000000000000252',
					'活动开启\n1月10日 05:00~1月12日 04:59',
					utc('2026-03-15T00:00:00Z'),
				),
			],
			{ now: utc('2026-03-20T00:00:00Z') },
		);
		expect(march[0]).toMatchObject({
			start_time: '2027-01-10 05:00',
			end_time: '2027-01-12 04:59',
		});
	});

	it('显式年份优先于跨年推断', () => {
		const pubTs = utc('2026-12-25T00:00:00Z');
		const now = utc('2026-12-31T00:00:00Z');

		const explicitNext = mapPcrPosts(
			[post('9000000000000000260', '活动开启\n2026/12/30 05:00~2027/1/14 23:59', pubTs)],
			{ now },
		);
		expect(explicitNext[0]).toMatchObject({
			start_time: '2026-12-30 05:00',
			end_time: '2027-01-14 23:59',
		});

		const explicitPast = mapPcrPosts(
			[post('9000000000000000261', '活动开启\n2025/1/5 05:00~2025/1/10 04:59', pubTs)],
			{ now },
		);
		expect(explicitPast[0]).toMatchObject({
			start_time: '2025-01-05 05:00',
			end_time: '2025-01-10 04:59',
		});
	});
});

describe('getPcrResponse', () => {
	const nowIso = '2026-12-30T00:00:00.000Z';
	// 45 天响应窗口：夹具活动在 now（2026-12-30T00:00Z）时仍在进行，能通过过滤。
	const items = [
		{
			id: '9000000000000000400',
			title: '活动开启',
			start_time: '2026-12-29 05:00',
			end_time: '2027-01-05 04:59',
		},
	];

	const makeEnv = (raw: string | null | Error) => {
		const get =
			raw instanceof Error
				? vi.fn().mockRejectedValue(raw)
				: vi.fn().mockResolvedValue(raw);
		return {
			env: { ICS_KV: { get } } as unknown as PcrEnv,
			get,
		};
	};

	it('命中快照时返回 data、刷新时间头且不设置 Cache-Control', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(Date.parse(nowIso));
		const raw = JSON.stringify({ generatedAt: '2026-12-29T00:00:00.000Z', items });
		const { env, get } = makeEnv(raw);

		const response = await getPcrResponse(env);

		expect(get).toHaveBeenCalledWith(PCR_SNAPSHOT_KEY, { type: 'text', cacheTtl: 300 });
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(response.headers.get('X-PCR-Source-Refreshed-At')).toBe('2026-12-29T00:00:00.000Z');
		expect(response.headers.get('X-PCR-Stale')).toBeNull();
		expect(response.headers.get('Cache-Control')).toBeNull();
		await expect(response.json()).resolves.toEqual({ code: 200, data: items });
	});

	it('快照超过 7 天时标记 stale 并在 body 追加 stale: true', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(Date.parse(nowIso));
		const raw = JSON.stringify({ generatedAt: '2026-12-01T00:00:00.000Z', items });
		const { env } = makeEnv(raw);

		const response = await getPcrResponse(env);

		expect(response.headers.get('X-PCR-Source-Refreshed-At')).toBe('2026-12-01T00:00:00.000Z');
		expect(response.headers.get('X-PCR-Stale')).toBe('true');
		expect(response.headers.get('Cache-Control')).toBeNull();
		await expect(response.json()).resolves.toEqual({ code: 200, data: items, stale: true });
	});

	it('恰好 7 天不算 stale', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(Date.parse(nowIso));
		const raw = JSON.stringify({ generatedAt: '2026-12-23T00:00:00.000Z', items });
		const { env } = makeEnv(raw);

		const response = await getPcrResponse(env);
		const body = (await response.json()) as { code: number; data: unknown[]; stale?: boolean };

		expect(response.headers.get('X-PCR-Stale')).toBeNull();
		expect(body).toEqual({ code: 200, data: items });
		expect('stale' in body).toBe(false);
	});

	it('缺少 generatedAt 时按 stale 处理且不设置刷新时间头', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(Date.parse(nowIso));
		const raw = JSON.stringify({ items });
		const { env } = makeEnv(raw);

		const response = await getPcrResponse(env);

		expect(response.headers.get('X-PCR-Source-Refreshed-At')).toBeNull();
		expect(response.headers.get('X-PCR-Stale')).toBe('true');
		await expect(response.json()).resolves.toEqual({ code: 200, data: items, stale: true });
	});

	it.each([
		['KV 返回 null', null],
		['KV 返回空字符串', ''],
		['KV 返回非法 JSON', '{not json'],
		['快照为 null', 'null'],
		['items 为空数组', JSON.stringify({ generatedAt: nowIso, items: [] })],
		['items 不是数组', JSON.stringify({ generatedAt: nowIso, items: 'x' })],
	])('快照为空或解析失败时返回空 data：%s', async (_name, raw) => {
		const { env } = makeEnv(raw as string | null);

		const response = await getPcrResponse(env);

		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(response.headers.get('X-PCR-Source-Refreshed-At')).toBeNull();
		expect(response.headers.get('X-PCR-Stale')).toBeNull();
		expect(response.headers.get('Cache-Control')).toBeNull();
		await expect(response.json()).resolves.toEqual({ code: 200, data: [] });
	});

	it('没有绑定 ICS_KV 时返回空 data', async () => {
		for (const env of [{}, { ICS_KV: undefined }] as PcrEnv[]) {
			const response = await getPcrResponse(env);

			expect(response.status).toBe(200);
			expect(response.headers.get('content-type')).toBe('application/json');
			await expect(response.json()).resolves.toEqual({ code: 200, data: [] });
		}
	});

	it('KV 读取抛错时记录错误并返回空 data', async () => {
		const error = new Error('boom');
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { env } = makeEnv(error);

		const response = await getPcrResponse(env);

		expect(errorSpy).toHaveBeenCalledWith('pcr snapshot read failed', error);
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/json');
		await expect(response.json()).resolves.toEqual({ code: 200, data: [] });
	});
});


describe('PCR 响应窗口：最近 45 天', () => {
	// now = 2026-12-31T00:00:00Z = 北京时间 2026-12-31 08:00；
	// 45 天前的边界 = 2026-11-16T00:00:00Z = 北京时间 2026-11-16 08:00。
	const nowMs = Date.parse('2026-12-31T00:00:00.000Z');
	const item = (id: string, start: unknown, end: unknown) => ({
		id,
		title: `活动 ${id}`,
		start_time: start,
		end_time: end,
	});

	const call = async (list: unknown[], generatedAt = '2026-12-31T00:00:00.000Z', now = nowMs) => {
		vi.spyOn(Date, 'now').mockReturnValue(now);
		const raw = JSON.stringify({ generatedAt, items: list });
		const env = { ICS_KV: { get: vi.fn().mockResolvedValue(raw) } } as unknown as PcrEnv;
		const response = await getPcrResponse(env);
		const body = (await response.json()) as { code: number; data: { id: string }[]; stale?: boolean };
		return { response, body };
	};

	it('窗口常量是 45 天', () => {
		expect(PCR_RESPONSE_WINDOW_DAYS).toBe(45);
	});

	it('北京时间字符串按 +08:00 解析为毫秒时间戳', () => {
		expect(parseBeijingTime('2026-12-30 05:00')).toBe(Date.parse('2026-12-29T21:00:00Z'));
		expect(parseBeijingTime('2026-11-16 00:00')).toBe(Date.parse('2026-11-15T16:00:00Z'));
		expect(parseBeijingTime('2028-02-29 05:00')).toBe(Date.parse('2028-02-28T21:00:00Z'));
		for (const bad of ['', '2026/12/30 05:00', '2026-12-30T05:00', '2026-12-30', '2026-13-01 00:00', '2026-12-30 24:00', '2026-12-30 05:60', '2026-02-31 05:00', '2026-04-31 05:00', undefined, null, 123]) {
			expect(Number.isNaN(parseBeijingTime(bad as unknown))).toBe(true);
		}
	});

	it('只返回 end_time 不早于 45 天前边界的条目，进行中与未来都保留', async () => {
		const list = [
			item('future', '2027-01-10 05:00', '2027-01-20 04:59'),
			item('ongoing', '2026-10-01 05:00', '2026-12-30 04:59'),
			item('recent-ended', '2026-12-01 05:00', '2026-12-10 04:59'),
			item('boundary', '2026-11-10 05:00', '2026-11-16 08:00'),
			item('just-expired', '2026-11-10 05:00', '2026-11-16 07:59'),
			item('expired', '2026-10-01 05:00', '2026-11-01 04:59'),
		];

		const { response, body } = await call(list);

		expect(response.status).toBe(200);
		expect(response.headers.get('X-PCR-Stale')).toBeNull();
		expect(body.code).toBe(200);
		// 顺序保持快照原序（快照本身按 start_time 升序）
		expect(body.data.map((x) => x.id)).toEqual(['future', 'ongoing', 'recent-ended', 'boundary']);
	});

	it('边界按北京时间判断：11-16 07:59 已出窗，11-16 08:00 仍在窗内', async () => {
		const list = [
			item('beijing-0759', '2026-11-01 05:00', '2026-11-16 07:59'),
			item('beijing-0800', '2026-11-01 05:00', '2026-11-16 08:00'),
		];

		const { body } = await call(list);

		// 若把北京时间误当 UTC 解析，beijing-0759 会错误地留在结果里（UTC 07:59 晚于边界 00:00Z）。
		expect(body.data.map((x) => x.id)).toEqual(['beijing-0800']);
	});

	it('end_time 缺失、非字符串或格式不合法的条目一律不返回', async () => {
		const list = [
			{ id: 'no-end', title: '缺 end_time', start_time: '2026-12-30 05:00' },
			{ id: 'no-fields', title: '旧夹具形状' },
			item('bad-format', '2026-12-30 05:00', '2026/12/30 05:00'),
			item('bad-type', '2026-12-30 05:00', 20261230),
			item('bad-date', '2026-12-30 05:00', '2026-13-40 05:00'),
			item('ok', '2026-12-30 05:00', '2026-12-31 04:59'),
		];

		const { body } = await call(list);

		expect(body.data.map((x) => x.id)).toEqual(['ok']);
	});

	it('全部出窗时返回空 data，但保留快照头与 stale 标记', async () => {
		const list = [item('expired', '2026-09-01 05:00', '2026-10-01 04:59')];

		const { response, body } = await call(list, '2026-12-01T00:00:00.000Z');

		expect(body).toEqual({ code: 200, data: [], stale: true });
		expect(response.headers.get('X-PCR-Source-Refreshed-At')).toBe('2026-12-01T00:00:00.000Z');
		expect(response.headers.get('X-PCR-Stale')).toBe('true');
		// 不自己写 Cache-Control，交给 applyWorkerCachePolicy 按空 data 标 no-store
		expect(response.headers.get('Cache-Control')).toBeNull();
	});

	it('窗口随请求时间滑动：同一份快照换 now 后结果不同', async () => {
		const list = [item('a', '2026-12-01 05:00', '2026-12-20 04:59')];

		const early = await call(list, '2026-12-31T00:00:00.000Z', Date.parse('2027-01-10T00:00:00Z'));
		const late = await call(list, '2026-12-31T00:00:00.000Z', Date.parse('2027-02-10T00:00:00Z'));

		expect(early.body.data.map((x) => x.id)).toEqual(['a']);
		expect(late.body.data).toEqual([]);
	});

	it('filterRecentPcrItems 不修改入参且对非数组元素安全', () => {
		const list = [item('a', '2026-12-30 05:00', '2026-12-31 04:59'), item('b', '2026-01-01 05:00', '2026-01-02 04:59')];
		const snapshot = JSON.stringify(list);

		const kept = filterRecentPcrItems(list, nowMs);

		expect(kept.map((x) => x.id)).toEqual(['a']);
		expect(kept[0]).toBe(list[0]);
		expect(JSON.stringify(list)).toBe(snapshot);
		expect(filterRecentPcrItems([null as unknown as { end_time?: unknown }], nowMs)).toEqual([]);
	});
});
