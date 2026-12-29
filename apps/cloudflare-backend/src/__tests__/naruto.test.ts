import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NarutoNewsDetail, NarutoNewsListItem, NarutoNewsListPayload } from '../naruto/DataType';
import {
	cleanNarutoTitle,
	getNarutoEventData,
	isNarutoNoticeTitleCandidate,
	NARUTO_DETAIL_API_URL,
	NARUTO_LIST_TIMEOUT_MS,
	NARUTO_OPEN_ENDED_HORIZON_DAYS,
	narutoHtmlToLines,
	normalizeNarutoImageUrl,
	normalizeNarutoTitleKey,
	parseNarutoNotice,
	parseNarutoTimeRange,
} from '../naruto/util';

/** 2026-12-28 12:00 北京时间；最新公告是 2026-12-24 23:48:23 发布的 12 月 25 日更新公告。 */
const NOW = new Date('2026-12-28T04:00:00Z');
const LATEST_PUBLISH = '2026-12-24 23:48:23';
const IMG = '//static.gametalk.qq.com/image/25/1798098806_5697eba91e30725eea8a741b531bce5d.png';

const okJson = (payload: unknown): Response =>
	({
		ok: true,
		status: 200,
		json: async () => payload,
	}) as Response;

const makeListItem = (
	id: string,
	time = LATEST_PUBLISH,
	title = '12月25日更新公告，自来也「妖怪奇谭」上架限时点券商店',
): NarutoNewsListItem => ({
	iNewsId: id,
	sTitle: title,
	sIdxTime: time,
	sCreated: time,
	sIMG: IMG,
	sAuthor: '火影忍者手游',
});

const makeDetail = (overrides: Partial<NarutoNewsDetail> = {}): NarutoNewsDetail => ({
	iNewsId: '18985246',
	sTitle: '12月25日更新公告，自来也「妖怪奇谭」上架限时点券商店',
	sIdxTime: LATEST_PUBLISH,
	sCreated: '2026-12-24 16:03:15',
	sIMG: IMG,
	sCoverList: [{ url: IMG, type: 'main', id: 1 }],
	sContent: '<p>正文</p>',
	...overrides,
});

const listPayload = (items: NarutoNewsListItem[]): NarutoNewsListPayload => ({
	status: 0,
	msg: { page: 1, pagesize: 30, total: items.length, totalpage: 1, result: items },
});

const detailPayload = (detail: NarutoNewsDetail) => ({ status: 0, msg: detail });

const stubFetch = (
	handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
) => {
	const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof URL ? input : new URL(String(input));
		return handler(url, init);
	});
	vi.stubGlobal('fetch', mock);
	return mock;
};

describe('naruto', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	describe('parseNarutoTimeRange', () => {
		it('典型无年份跨年区间：12月25日12:00至3月17日22:00', () => {
			const r = parseNarutoTimeRange('活动时间：12月25日12:00至3月17日22:00', LATEST_PUBLISH);
			expect(r).toMatchObject({
				start_time: '2026-12-25 12:00',
				end_time: '2027-03-17 22:00',
				openEnded: false,
			});
		});

		it('带年份：显式 2026 → 2027', () => {
			const r = parseNarutoTimeRange('活动时间：2026年10月23日00:00至2027年1月17日24:00', LATEST_PUBLISH);
			expect(r).toMatchObject({ start_time: '2026-10-23 00:00', end_time: '2027-01-18 00:00' });
		});

		it('24:00 归一为次日 00:00（含跨年）', () => {
			expect(parseNarutoTimeRange('12月25日00:00至1月3日24:00', LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-25 00:00',
				end_time: '2027-01-04 00:00',
			});
			expect(parseNarutoTimeRange('12月18日00:00至12月24日24:00', '2026-12-17 18:00:14')).toMatchObject({
				start_time: '2026-12-18 00:00',
				end_time: '2026-12-25 00:00',
			});
			expect(parseNarutoTimeRange('12月25日24:00至12月26日02:00', LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-26 00:00',
				end_time: '2026-12-26 02:00',
			});
		});

		it('缺年份沿用公告年，而非当前年', () => {
			const older = parseNarutoTimeRange('活动时间：12月25日12:00至3月17日22:00', '2025-12-24 23:48:23');
			expect(older).toMatchObject({ start_time: '2025-12-25 12:00', end_time: '2026-03-17 22:00' });
		});

		it('12 月公告里的 1 月活动推断到次年', () => {
			expect(parseNarutoTimeRange('1月5日10:00至1月15日10:00', LATEST_PUBLISH)).toMatchObject({
				start_time: '2027-01-05 10:00',
				end_time: '2027-01-15 10:00',
			});
		});

		it('结束早于/等于开始且缺结束年份时跨年递推', () => {
			expect(parseNarutoTimeRange('12月25日12:00至12月24日12:00', LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-25 12:00',
				end_time: '2027-12-24 12:00',
			});
		});

		it('只写开始年份时，结束缺年份可跨年', () => {
			expect(parseNarutoTimeRange('2026年12月25日12:00至1月3日22:00', LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-25 12:00',
				end_time: '2027-01-03 22:00',
			});
		});

		it.each(['至', '到', '-', '~', '～', '—'])('连接符 %s', (connector) => {
			const r = parseNarutoTimeRange(`12月25日12:00${connector}1月3日22:00`, LATEST_PUBLISH);
			expect(r).toMatchObject({ start_time: '2026-12-25 12:00', end_time: '2027-01-03 22:00' });
		});

		it('点/时与半、分写法', () => {
			expect(parseNarutoTimeRange('12月25日12点至1月3日22点', LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-25 12:00',
				end_time: '2027-01-03 22:00',
			});
			expect(parseNarutoTimeRange('12月25日12点半到1月3日22时30分', LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-25 12:30',
				end_time: '2027-01-03 22:30',
			});
			expect(parseNarutoTimeRange('12月25日0点整至12月26日24点', LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-25 00:00',
				end_time: '2026-12-27 00:00',
			});
		});

		it('招募时间与全角空格、span 拆分文本', () => {
			expect(parseNarutoTimeRange('招募时间：12月18日00:00至3月17日22:00', '2026-12-17 18:00:14')).toMatchObject({
				start_time: '2026-12-18 00:00',
				end_time: '2027-03-17 22:00',
			});
			expect(parseNarutoTimeRange('活动时间：\u300012月25日 12:00\u3000至\u30003月17日 22:00', LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-25 12:00',
				end_time: '2027-03-17 22:00',
			});
		});

		it('每日时段：11月27日至12月3日 每天12:00至21:00', () => {
			expect(parseNarutoTimeRange('活动时间：11月27日至12月3日 每天12:00至21:00', '2026-11-26 16:50:15')).toMatchObject({
				start_time: '2026-11-27 12:00',
				end_time: '2026-12-03 21:00',
			});
		});

		it('无结束时间的「开始」开放项：保留 start，end=start+30天并带 openEnded', () => {
			const future = parseNarutoTimeRange('活动时间：1月1日00:00开始', LATEST_PUBLISH);
			expect(future).toMatchObject({
				start_time: '2027-01-01 00:00',
				end_time: '2027-01-31 00:00',
				openEnded: true,
			});
			const monthly = parseNarutoTimeRange('活动时间：12月1日05:00开始', '2026-11-26 16:50:15');
			expect(monthly).toMatchObject({ start_time: '2026-12-01 05:00' });
			expect(monthly?.endMs).toBe(monthly!.startMs + NARUTO_OPEN_ENDED_HORIZON_DAYS * 24 * 60 * 60 * 1000);
			expect(monthly?.endMs).toBeGreaterThan(monthly!.startMs);
		});

		it.each([
			'',
			'活动时间：',
			'活动时间：12月25日12:00',
			'活动时间：12月25日12:00至',
			'活动时间：12月25日12:00至1月3日',
			'活动时间：12月25日至1月3日',
			'活动时间：12月25日12:00至1月3日25:00',
			'活动时间：12月25日12:00至1月3日24:30',
			'活动时间：12月25日12:00至1月3日12:60',
			'活动时间：2月30日10:00至3月2日10:00',
			'活动时间：13月1日10:00至13月2日10:00',
			'活动时间：11月5日版本更新后至11月19日24:00',
			'活动时间：11月13日00:00至下次高招更新',
			'活动时间：2026年12月25日12:00至2026年12月24日12:00',
			'活动时间：12月25日12:00至1月3日22:00（以实际为准）',
		])('非法/不完整/模糊时间返回 null：%s', (input) => {
			expect(parseNarutoTimeRange(input, LATEST_PUBLISH)).toBeNull();
		});

		it('说明：2月29日无年份在 2026 年锚点附近会落到 2028 闰年', () => {
			expect(parseNarutoTimeRange('活动时间：2月29日10:00至3月2日10:00', LATEST_PUBLISH)).toMatchObject({
				start_time: '2028-02-29 10:00',
				end_time: '2028-03-02 10:00',
			});
		});
	});

	describe('HTML 文本、标题清洗与工具函数', () => {
		it('块标签/br 换行、span 不拆词、实体解码、NBSP 与全角空格归一', () => {
			const lines = narutoHtmlToLines(
				'<p>]各位忍者学员：</p><p>&gt;&gt;&gt;自来也[妖怪奇谭]限时登场</p><p>活动时间：12月25日<span>12:00</span>&nbsp;至3月17日<strong>22:00</strong></p><p>参与条件：等级&ge;20级</p><div>活动时间：1月1日00:00&nbsp;开始</div>',
			);
			expect(lines).toEqual([
				']各位忍者学员：',
				'>>>自来也[妖怪奇谭]限时登场',
				'活动时间：12月25日12:00 至3月17日22:00',
				'参与条件：等级≥20级',
				'活动时间：1月1日00:00 开始',
			]);
			expect(parseNarutoTimeRange(lines[2], LATEST_PUBLISH)).toMatchObject({
				start_time: '2026-12-25 12:00',
				end_time: '2027-03-17 22:00',
			});
		});

		it('br 分行与正文控制字符 \\x05 不阻碍解析', () => {
			const lines = narutoHtmlToLines('<p>活动时间：11月6日05:00\x05至11月13日05:00</p><p>第二行<br>仍可解析</p>');
			expect(lines[0]).toBe('活动时间：11月6日05:00至11月13日05:00');
			expect(lines[1]).toBe('第二行');
			expect(lines[2]).toBe('仍可解析');
			expect(parseNarutoTimeRange(lines[0], '2026-11-06 11:23:41')).toMatchObject({
				start_time: '2026-11-06 05:00',
				end_time: '2026-11-13 05:00',
			});
		});

		it('cleanNarutoTitle 去掉 >>>、装饰符、折叠空白并拒绝空/纯符号/超长', () => {
			expect(cleanNarutoTitle('>>>自来也[妖怪奇谭]限时登场')).toBe('自来也[妖怪奇谭]限时登场');
			expect(cleanNarutoTitle('  >>>  ◆十一周年：总览 ★ ')).toBe('十一周年：总览');
			expect(cleanNarutoTitle('>>>活动   名称')).toBe('活动 名称');
			expect(cleanNarutoTitle('>>>')).toBeNull();
			expect(cleanNarutoTitle('>>>★☆◆◇※')).toBeNull();
			expect(cleanNarutoTitle('')).toBeNull();
			expect(cleanNarutoTitle(`>>>${'长'.repeat(61)}`)).toBeNull();
		});

		it('banner 协议相对/http 补成 https', () => {
			expect(normalizeNarutoImageUrl('//static.gametalk.qq.com/a.png')).toBe('https://static.gametalk.qq.com/a.png');
			expect(normalizeNarutoImageUrl('http://static.gametalk.qq.com/a.png')).toBe('https://static.gametalk.qq.com/a.png');
			expect(normalizeNarutoImageUrl('https://static.gametalk.qq.com/a.png')).toBe('https://static.gametalk.qq.com/a.png');
			expect(normalizeNarutoImageUrl('javascript:alert(1)')).toBeUndefined();
			expect(normalizeNarutoImageUrl('')).toBeUndefined();
		});

		it('公告标题预筛：更新/活动/招募保留，停机/处罚/公示排除', () => {
			expect(isNarutoNoticeTitleCandidate('12月25日更新公告，自来也「妖怪奇谭」上架限时点券商店')).toBe(true);
			expect(isNarutoNoticeTitleCandidate('11月13日更新公告，川木「楔二」即将登场')).toBe(true);
			expect(isNarutoNoticeTitleCandidate('周年庆活动公告')).toBe(true);
			expect(isNarutoNoticeTitleCandidate('限定招募开启')).toBe(true);
			expect(isNarutoNoticeTitleCandidate('11月12日新版本停机公告')).toBe(false);
			expect(isNarutoNoticeTitleCandidate('究极武斗赛作弊处罚公告')).toBe(false);
			expect(isNarutoNoticeTitleCandidate('概率公示')).toBe(false);
		});
	});

	describe('parseNarutoNotice', () => {
		it('解析真实风格正文：活动/招募、未来保留、历史剔除、标题清洗、linkUrl，不返回公告级 banner', () => {
			const content = [
				'<p>]各位忍者学员：</p><p>&nbsp;</p><p>最新活动</p>',
				'<p>&gt;&gt;&gt;自来也[妖怪奇谭]限时登场</p>',
				'<p>活动时间：12月25日<span>12:00</span>至3月17日22:00</p>',
				'<p>参与条件：等级&ge;20级</p><p>活动内容：全新忍者上架。</p><p>&nbsp;</p>',
				'<p>&gt;&gt;&gt;十一周年招募 十一周年特别纪念忍者登场</p>',
				'<p>招募时间：12月18日00:00至3月17日22:00</p><p>参与条件：等级≥20级</p>',
				'<p>&gt;&gt;&gt;冬日有礼 我爱罗[冬日限定]登场</p>',
				'<p>活动时间：12月18日05:00至12月25日24:00</p>',
				'<p>&gt;&gt;&gt;首充双倍重置</p><p>活动时间：1月1日00:00开始</p>',
				'<p>&gt;&gt;&gt;寒假登录礼</p><p>活动时间：1月1日00:00至1月5日24:00</p>',
			].join('');
			const detail = makeDetail({ sContent: content });
			const result = parseNarutoNotice(detail, NOW);

			expect(result.map((item) => item.title)).toEqual([
				'自来也[妖怪奇谭]限时登场',
				'十一周年招募 十一周年特别纪念忍者登场',
				'寒假登录礼',
			]);
			expect(result[0]).toMatchObject({
				title: '自来也[妖怪奇谭]限时登场',
				start_time: '2026-12-25 12:00',
				end_time: '2027-03-17 22:00',
				linkUrl: 'https://hyrz.qq.com/web202003/newsDetails.html?aid=18985246',
			});
			expect(result.every((item) => !('banner' in item))).toBe(true);
			expect(result[0]).not.toHaveProperty('content');
			expect(result[1]).toMatchObject({ start_time: '2026-12-18 00:00', end_time: '2027-03-17 22:00' });
			expect(result[2]).toMatchObject({ title: '寒假登录礼', start_time: '2027-01-01 00:00', end_time: '2027-01-06 00:00' });
			// 只有开始、没有官方结束时间的开放项不输出估算区间（首充双倍重置）。
			expect(result.some((item) => item.title === '首充双倍重置')).toBe(false);
			// 12月18日05:00 → 12月25日24:00 已于 12月26日 00:00 结束，被 now 剔除。
			expect(result.some((item) => item.title.includes('冬日有礼'))).toBe(false);
		});

		it('即使上游有 sIMG/sCoverList，公开活动也不返回公告级 banner', () => {
			const detail = makeDetail({
				sIMG: '',
				sCoverList: [{ url: 'http://static.gametalk.qq.com/cover.jpg' }],
				sContent: '<p>>>>测试活动</p><p>活动时间：12月25日00:00至1月3日24:00</p>',
			});
			const result = parseNarutoNotice(detail, NOW);
			expect(result).toHaveLength(1);
			expect(result[0]).not.toHaveProperty('banner');
		});

		it('同一篇多个同名阶段都保留且 id 不同；参与条件/活动内容不会混入标题', () => {
			const detail = makeDetail({
				sContent: [
					'<p>&gt;&gt;&gt;特惠礼包</p>',
					'<p>活动时间：12月25日00:00至12月31日24:00</p>',
					'<p>勾玉特惠礼包：包含4级勾玉，限购。</p>',
					'<p>活动时间：12月25日00:00至1月5日24:00</p>',
					'<p>战力特惠礼包：包含声望，限购。</p>',
					'<p>参与条件：等级≥20级</p>',
					'<p>活动内容：活动期间可购买。</p>',
					'<p>&gt;&gt;&gt;不完整活动</p><p>活动时间：12月25日12:00</p>',
					'<p>&gt;&gt;&gt;模糊活动</p><p>活动时间：11月5日版本更新后至11月19日24:00</p>',
					'<p>&gt;&gt;&gt;异常日期</p><p>活动时间：2月30日10:00至3月2日10:00</p>',
				].join(''),
			});
			const result = parseNarutoNotice(detail, NOW);
			expect(result).toHaveLength(2);
			expect(result.every((item) => item.title === '特惠礼包')).toBe(true);
			expect(result.map((item) => item.end_time)).toEqual(['2027-01-01 00:00', '2027-01-06 00:00']);
			expect(result[0].id).not.toBe(result[1].id);
			expect(result.every((item) => !item.title.includes('参与条件') && !item.title.includes('活动内容'))).toBe(true);
		});

		it('普通段落小标题可覆盖上方遗留的 >>> 标题（限时点券商店）', () => {
			const detail = makeDetail({
				sIdxTime: '2026-12-10 17:15:45',
				sContent: [
					'<p>&gt;&gt;&gt;百战试炼：送神秘面具男</p>',
					'<p>活动时间：8月7日05:00至12月25日05:00</p>',
					'<p>活动内容：完成试炼任务。</p>',
					'<p>限时点券商店</p>',
					'<p>活动时间：12月4日12:00至3月17日22:00</p>',
					'<p>可消耗限时点券购买商品。</p>',
				].join(''),
			});
			const result = parseNarutoNotice(detail, NOW);
			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				title: '限时点券商店',
				start_time: '2026-12-04 12:00',
				end_time: '2027-03-17 22:00',
			});
		});

		it('br 把时间拆成两行（如 12:00<br>至…）仍能续行解析', () => {
			const detail = makeDetail({
				sContent: '<p>&gt;&gt;&gt;跨行时间活动</p><p>活动时间：12月25日12:00<br>至3月17日22:00</p><p>参与条件：等级≥20级</p>',
			});
			const result = parseNarutoNotice(detail, NOW);
			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				title: '跨行时间活动',
				start_time: '2026-12-25 12:00',
				end_time: '2027-03-17 22:00',
			});
		});

		it('ID 稳定：不随数组下标/重复解析/时刻变化（过滤窗口内）', () => {
			const a = '<p>>>>活动甲</p><p>活动时间：12月25日05:00至1月8日05:00</p>';
			const b = '<p>>>>活动乙</p><p>活动时间：12月24日05:00至1月8日05:00</p>';
			const first = parseNarutoNotice(makeDetail({ sContent: `${a}${b}` }), NOW);
			const swapped = parseNarutoNotice(makeDetail({ sContent: `${b}${a}` }), NOW);
			const later = parseNarutoNotice(makeDetail({ sContent: `${a}${b}` }), new Date('2026-12-29T04:00:00Z'));
			const idOf = (rows: ReturnType<typeof parseNarutoNotice>, title: string) => rows.find((row) => row.title === title)?.id;
			expect(idOf(first, '活动甲')).toBe(idOf(swapped, '活动甲'));
			expect(idOf(first, '活动甲')).toBe(idOf(later, '活动甲'));
			expect(idOf(first, '活动乙')).toBe(idOf(swapped, '活动乙'));
			expect(idOf(first, '活动甲')).not.toBe(idOf(first, '活动乙'));
			expect(idOf(first, '活动甲')).toMatch(/^naruto_[0-9a-f]{8}$/);
		});
	});

	describe('getNarutoEventData（mock fetch）', () => {
		it('只拉第一页 30 条，只请求窗口内最近最多 6 篇更新公告的详情，并带超时 signal', async () => {
			const items: NarutoNewsListItem[] = [
				makeListItem('200', '2026-12-24 23:48:23', '12月25日更新公告，新版本'),
				makeListItem('199', '2026-12-22 10:00:00', '12月22日更新公告，加更'),
				makeListItem('198', '2026-12-20 10:00:00', '12月20日活动公告，周末'),
				makeListItem('197', '2026-12-18 10:00:00', '12月18日更新公告，预告'),
				makeListItem('196', '2026-12-15 10:00:00', '12月15日更新公告，维护后'),
				makeListItem('195', '2026-12-12 10:00:00', '12月12日更新公告，第六篇'),
				// 以下在 42 天窗口内但按发布时间排第 7/8，应被最多 6 篇上限截断。
				makeListItem('194', '2026-12-08 10:00:00', '12月8日更新公告，第七篇'),
				makeListItem('193', '2026-12-05 10:00:00', '12月5日更新公告，第八篇'),
				// 窗口外（NOW-42d = 2026-11-16 12:00 北京时间）。
				makeListItem('190', '2026-11-10 10:00:00', '11月10日更新公告，太旧'),
				// 窗口内但非活动公告。
				makeListItem('189', '2026-12-23 10:00:00', '12月23日新版本停机公告'),
				makeListItem('188', '2026-12-21 10:00:00', '究极武斗赛作弊处罚公告'),
				// 未来时间戳不当作已发布。
				makeListItem('187', '2026-12-30 10:00:00', '12月30日更新公告，尚未发布'),
			];
			const contentById: Record<string, string> = {};
			for (const item of items) {
				const id = String(item.iNewsId);
				contentById[id] = `<p>>>>活动${id}</p><p>活动时间：12月25日05:00至1月8日05:00</p>`;
			}
			const fetchMock = stubFetch((url) => {
				if (url.hostname === 'apps.game.qq.com' && url.searchParams.get('p1') === 'searchNewsKeywordsList') {
					return okJson(listPayload(items));
				}
				if (url.hostname === 'apps.game.qq.com' && url.pathname.includes('searchNews.php')) {
					const id = url.searchParams.get('id') ?? '';
					return okJson({
						status: 0,
						msg: makeDetail({ iNewsId: id, sContent: contentById[id] ?? '<p>无活动</p>' }),
					});
				}
				throw new Error(`unexpected url ${url}`);
			});

			const result = await getNarutoEventData(NOW);
			const calledUrls = fetchMock.mock.calls.map(([input]) => new URL(String(input)));
			const listCalls = calledUrls.filter((url) => url.searchParams.get('p1') === 'searchNewsKeywordsList');
			const detailCalls = calledUrls.filter((url) => url.pathname.includes('searchNews.php'));

			expect(listCalls).toHaveLength(1);
			expect(listCalls[0].searchParams.get('p0')).toBe('25');
			expect(listCalls[0].searchParams.get('page')).toBe('1');
			expect(listCalls[0].searchParams.get('pagesize')).toBe('30');
			expect(listCalls[0].searchParams.get('order')).toBe('sIdxTime');
			expect(listCalls[0].searchParams.get('type')).toBe('iTag');
			expect(listCalls[0].searchParams.get('id')).toBe('18812');
			expect(listCalls[0].searchParams.get('source')).toBe('web_ingame');
			expect(detailCalls.map((url) => url.searchParams.get('id'))).toEqual(['200', '199', '198', '197', '196', '195']);
			for (const url of detailCalls) {
				expect(url.origin + url.pathname).toBe(NARUTO_DETAIL_API_URL.split('?')[0]);
				expect(url.searchParams.get('p0')).toBe('25');
				expect(url.searchParams.get('p1')).toBe('1');
				expect(url.searchParams.get('source')).toBe('web_ingame');
			}
			// 30 条列表只取 1 页；详情 6 次而不是 30/600 次。
			expect(fetchMock).toHaveBeenCalledTimes(7);
			expect(fetchMock).toHaveBeenCalledTimes(1 + 6);
			expect(result).toHaveLength(6);
			for (const [, init] of fetchMock.mock.calls) {
				expect(init?.signal).toBeInstanceOf(AbortSignal);
			}
			expect(NARUTO_LIST_TIMEOUT_MS).toBe(10_000);
		});

		it('详情并发不超过 4', async () => {
			const items = Array.from({ length: 6 }, (_, i) =>
				makeListItem(String(300 + i), `2026-12-${String(24 - i).padStart(2, '0')} 12:00:00`, `12月${24 - i}日更新公告`),
			);
			let active = 0;
			let maxActive = 0;
			const fetchMock = stubFetch(async (url) => {
				if (url.searchParams.get('p1') === 'searchNewsKeywordsList') return okJson(listPayload(items));
				active += 1;
				maxActive = Math.max(maxActive, active);
				await new Promise((resolve) => setTimeout(resolve, 15));
				active -= 1;
				const id = url.searchParams.get('id') ?? '';
				return okJson(
					detailPayload(
						makeDetail({ iNewsId: id, sContent: `<p>>>>活动${id}</p><p>活动时间：12月25日05:00至1月8日05:00</p>` }),
					),
				);
			});
			const result = await getNarutoEventData(NOW);
			expect(result).toHaveLength(6);
			expect(maxActive).toBe(4);
			expect(fetchMock).toHaveBeenCalledTimes(7);
		});

		it('多公告复述/延期同一活动：采用最新公告版本并保留仅旧公告独有的活动', async () => {
			const older = makeListItem('100', '2026-12-10 17:15:45', '12月10日更新公告，旧版');
			const newer = makeListItem('200', '2026-12-24 23:48:23', '12月25日更新公告，新版');
			const details: Record<string, NarutoNewsDetail> = {
				'100': makeDetail({
					iNewsId: '100',
					sIdxTime: older.sIdxTime,
					sContent: [
						'<p>&gt;&gt;&gt;十一周年：千亿补贴</p><p>活动时间：12月4日12:00至1月10日22:00</p>',
						'<p>&gt;&gt;&gt;旧公告独有活动</p><p>活动时间：12月10日05:00至1月5日05:00</p>',
						'<p>&gt;&gt;&gt;已被新版缩期的活动</p><p>活动时间：12月10日05:00至1月20日05:00</p>',
					].join(''),
				}),
				'200': makeDetail({
					iNewsId: '200',
					sIdxTime: newer.sIdxTime,
					sContent: [
						'<p>&gt;&gt;&gt;十一周年：千亿补贴</p><p>活动时间：12月4日12:00至3月17日22:00</p>',
						'<p>&gt;&gt;&gt;已被新版缩期的活动</p><p>活动时间：12月10日05:00至12月20日24:00</p>',
					].join(''),
				}),
			};
			stubFetch((url) => {
				if (url.searchParams.get('p1') === 'searchNewsKeywordsList') return okJson(listPayload([older, newer]));
				const id = url.searchParams.get('id') ?? '';
				return okJson(detailPayload(details[id]));
			});
			const result = await getNarutoEventData(NOW);
			const repeated = result.filter((item) => item.title === '十一周年：千亿补贴');
			expect(repeated).toHaveLength(1);
			expect(repeated[0]).toMatchObject({
				title: '十一周年：千亿补贴',
				start_time: '2026-12-04 12:00',
				end_time: '2027-03-17 22:00',
				linkUrl: 'https://hyrz.qq.com/web202003/newsDetails.html?aid=200',
			});
			// 旧公告的版本 end=2027-01-10，如果错误保留旧版会多出一条；且新版将另一活动缩期到 12/20 已结束，旧版不得复活。
			expect(result.some((item) => item.title === '已被新版缩期的活动')).toBe(false);
			expect(result.find((item) => item.title === '旧公告独有活动')).toMatchObject({
				start_time: '2026-12-10 05:00',
				end_time: '2027-01-05 05:00',
				linkUrl: 'https://hyrz.qq.com/web202003/newsDetails.html?aid=100',
			});
			// 同一活动 id 由标题+开始时间决定，不依赖承载它的公告 id。
			const expectedId = parseNarutoNotice(details['200'], NOW).find((item) => item.title === '十一周年：千亿补贴')?.id;
			expect(repeated[0].id).toBe(expectedId);
		});

		it('两次调用（列表顺序不同、now 不同但仍在窗口内）返回相同 id', async () => {
			const a = makeListItem('501', '2026-12-24 23:48:23', '12月25日更新公告，A');
			const b = makeListItem('500', '2026-12-17 18:00:14', '12月18日更新公告，B');
			const detailA = makeDetail({
				iNewsId: '501',
				sIdxTime: a.sIdxTime,
				sContent: '<p>>>>周年活动</p><p>活动时间：12月25日05:00至3月17日22:00</p>',
			});
			const detailB = makeDetail({
				iNewsId: '500',
				sIdxTime: b.sIdxTime,
				sContent: '<p>>>>旧活动</p><p>活动时间：12月18日05:00至1月1日05:00</p>',
			});
			const run = async (list: NarutoNewsListItem[], now: Date) => {
				stubFetch((url) => {
					if (url.searchParams.get('p1') === 'searchNewsKeywordsList') return okJson(listPayload(list));
					const id = url.searchParams.get('id');
					return okJson(detailPayload(id === '501' ? detailA : detailB));
				});
				return getNarutoEventData(now);
			};
			const first = await run([a, b], NOW);
			const second = await run([b, a], new Date('2026-12-29T04:00:00Z'));
			expect(first.map((item) => item.id)).toEqual(second.map((item) => item.id));
			expect(first[0].id).toMatch(/^naruto_[0-9a-f]{8}$/);
		});

		it('列表 HTTP 非 2xx 抛错并带状态码', async () => {
			const fetchMock = stubFetch(() => ({
				ok: false,
				status: 503,
				text: async () => 'service unavailable',
				json: async () => ({}),
			}) as Response);
			await expect(getNarutoEventData(NOW)).rejects.toThrow(/Upstream 503/);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it('列表业务 status 非 0 抛错并带 status 与 msg', async () => {
			stubFetch(() => okJson({ status: 1, msg: 'system busy' }));
			await expect(getNarutoEventData(NOW)).rejects.toThrow(/Naruto list API error: status=1.*system busy/);
		});

		it('列表结构漂移（msg.result 缺失）抛错', async () => {
			stubFetch(() => okJson({ status: 0, msg: { total: 0 } }));
			await expect(getNarutoEventData(NOW)).rejects.toThrow(/msg\.result is not an array/);
		});

		it('详情 HTTP 非 2xx：唯一详情失败时抛错并带状态码', async () => {
			const item = makeListItem('601');
			stubFetch((url) => {
				if (url.searchParams.get('p1') === 'searchNewsKeywordsList') return okJson(listPayload([item]));
				return {
					ok: false,
					status: 502,
					text: async () => 'bad gateway',
					json: async () => ({}),
				} as Response;
			});
			await expect(getNarutoEventData(NOW)).rejects.toThrow(/Upstream 502/);
		});

		it('详情业务 status 非 0 抛错并带 id', async () => {
			const item = makeListItem('602');
			stubFetch((url) => {
				if (url.searchParams.get('p1') === 'searchNewsKeywordsList') return okJson(listPayload([item]));
				return okJson({ status: 500, msg: 'detail backend error' });
			});
			await expect(getNarutoEventData(NOW)).rejects.toThrow(/Naruto detail API error: status=500 \(id=602\)/);
		});

		it('详情结构漂移（sContent 缺失）抛错', async () => {
			const item = makeListItem('603');
			stubFetch((url) => {
				if (url.searchParams.get('p1') === 'searchNewsKeywordsList') return okJson(listPayload([item]));
				return okJson({ status: 0, msg: { iNewsId: '603', sTitle: 'x', sIdxTime: LATEST_PUBLISH } });
			});
			await expect(getNarutoEventData(NOW)).rejects.toThrow(/sContent missing/);
		});

		it('HTTP 200/status 0 但最终有效活动为 0 时抛错，不静默返回空数组', async () => {
			const item = makeListItem('604');
			stubFetch((url) => {
				if (url.searchParams.get('p1') === 'searchNewsKeywordsList') return okJson(listPayload([item]));
				return okJson(
					detailPayload(
						makeDetail({
							iNewsId: '604',
							sContent: '<p>&gt;&gt;&gt;已结束活动</p><p>活动时间：11月1日05:00至11月10日05:00</p><p>无时间的公告结尾</p>',
						}),
					),
				);
			});
			await expect(getNarutoEventData(NOW)).rejects.toThrow(/Naruto returned no active activities/);
		});

		it('列表 200/status 0 但没有窗口内候选公告时也抛错', async () => {
			stubFetch(() => okJson(listPayload([makeListItem('605', '2026-10-01 10:00:00')])));
			await expect(getNarutoEventData(NOW)).rejects.toThrow(/Naruto returned no active activities/);
		});
	});
});
