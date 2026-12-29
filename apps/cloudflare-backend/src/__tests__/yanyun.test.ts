import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_YANYUN_EXTRACT_OPTIONS,
	YANYUN_FETCH_POLICY,
	YANYUN_OFFICIAL_LIST_URL,
	extractYanyunActivitiesFromDetail,
	extractYanyunActivitiesFromHtml,
	getYanyunEventData,
	parseYanyunDetail,
	parseYanyunListHtml,
	parseYanyunRange,
} from '../yanyun/util';

const ARTICLE_URL = (id: number, ymd = '20261225') =>
	`https://www.yysls.cn/news/official/${ymd}/37780_${id}.html`;

const detailHtml = (options: {
	title?: string;
	date?: string;
	body?: string;
	banner?: string;
}) => {
	const banner = options.banner ?? '//nie.res.netease.com/r/pic/20261225/banner.jpg';
	return `<!doctype html><html><head><meta charset="utf-8"><title>detail</title></head><body>
		<h1 class="title artTitle"> ${options.title ?? '测试文章'} </h1>
		<div class="artDate"><span class="type">新闻</span><span class="txt">${options.date ?? '2026-12-25'}</span></div>
		<div class="art-text artText">${banner ? `<p><img src="${banner}" /></p>` : ''}${options.body ?? ''}</div>
	</body></html>`;
};

const listHtml = (items: Array<{ id: number; title?: string; date?: string; day: string; ymd?: string; label?: string; summary?: string }>) => {
	const rows = items
		.map(
			(item) => `<li><div class="news-container">
				<a class="news" target="_blank" href="${ARTICLE_URL(item.id, item.ymd)}" title="${item.title ?? `文章${item.id}`}">
					<div class="mess"><p class="news-tit"><i class="news-label">${item.label ?? '新闻'}</i>${item.title ?? `文章${item.id}`}</p><p class="news-text">${item.summary ?? '摘要'}</p></div>
					<div class="date"><p class="date-day">${item.day}</p></div>
				</a>
			</div></li>`,
		)
		.join('');
	return `<!doctype html><html><body><div class="news-list"><ul>${rows}</ul></div></body></html>`;
};

const htmlResponse = (html: string, status = 200) =>
	new Response(html, { status, headers: { 'Content-Type': 'text/html' } });

describe('yanyun list / detail HTML parsing', () => {
	it('解析官方列表的链接、标题、标签、摘要、列表月日', () => {
		const html = listHtml([
			{
				id: 1324054,
				title: '12月25日丨清籁限定套装【岁华·碧海流辉】登场',
				day: '12/25',
				summary: '二周年特别演出详细信息官宣',
			},
		]);
		const [item] = parseYanyunListHtml(html);
		expect(item).toEqual({
			title: '12月25日丨清籁限定套装【岁华·碧海流辉】登场',
			url: 'https://www.yysls.cn/news/official/20261225/37780_1324054.html',
			label: '新闻',
			summary: '二周年特别演出详细信息官宣',
			listDate: '12/25',
		});
	});

	it('列表结构缺失或 0 条时抛错', () => {
		expect(() => parseYanyunListHtml('<html><body>no list</body></html>')).toThrow(/missing \.news-list/);
		expect(() => parseYanyunListHtml('<div class="news-list"></div>')).toThrow(/no a\.news/);
	});

	it('解析详情字段、首图 https 化、语义/加粗小标题，并忽略 CSS 与预研注脚', () => {
		const html = detailHtml({
			title: ' 测试文章标题 ',
			date: ' 2026-12-25 ',
			banner: '//nie.res.netease.com/r/pic/20261225/first.jpg',
			body: `
				<style>.video_ctn{background:url(https://cdn.example.com/css-only.jpg)}</style>
				<h3>周年纪念限定套装 <strong>【岁华·碧海流辉】</strong></h3>
				<p><strong>全新活动</strong></p>
				<p><strong>【福龟寻乐梦】</strong></p>
				<p>*预研中效果，请以最终上线为准</p>
				<section><p>12月25日版本更新后，活动开启。</p></section>
				<p><img src="https://nie.res.netease.com/r/pic/second.jpg" /></p>
			`,
		});
		const detail = parseYanyunDetail(html);
		expect(detail.title).toBe('测试文章标题');
		expect(detail.publishDate).toBe('2026-12-25');
		expect(detail.banner).toBe('https://nie.res.netease.com/r/pic/20261225/first.jpg');
		expect(detail.imageCount).toBe(2);
		expect(detail.imageOnly).toBe(false);
		expect(detail.textLength).toBeGreaterThan(0);
		expect(detail.textLength).toBeLessThan(200); // CSS/注脚没有混入可读文字
		expect(detail.blocks.map((block) => [block.text, block.heading, block.headingKind])).toEqual([
			['周年纪念限定套装 【岁华·碧海流辉】', true, 'semantic'],
			['全新活动', true, 'emphasis'],
			['【福龟寻乐梦】', true, 'emphasis'],
			['12月25日版本更新后，活动开启。', false, undefined],
		]);
	});

	it('详情模板缺失（200 但无 artTitle/artDate/artText）抛错', () => {
		expect(() => parseYanyunDetail('<html><body><p>old template</p></body></html>')).toThrow(/detail template missing/);
		expect(() => parseYanyunDetail('<h1 class="artTitle">只有标题</h1>')).toThrow(/detail template missing/);
	});
});

describe('yanyun pure date range parser', () => {
	it('两端带年份和时刻', () => {
		expect(parseYanyunRange('活动时间：2026年12月25日10:00至2027年1月5日23:59', '2026-12-20')).toEqual({
			start_time: '2026-12-25 10:00',
			end_time: '2027-01-05 23:59',
			startPrecision: 'exact',
			endPrecision: 'exact',
		});
	});

	it('不带年份：继承发布年；结束只有月日时不带时刻按 23:59', () => {
		expect(parseYanyunRange('12月1日10:00到12月15日10:00', '2026-11-28')).toEqual({
			start_time: '2026-12-01 10:00',
			end_time: '2026-12-15 10:00',
			startPrecision: 'exact',
			endPrecision: 'exact',
		});
		expect(parseYanyunRange('12月18日至2027年1月15日期间', '2026-12-18')).toEqual({
			start_time: '2026-12-18 05:00',
			end_time: '2027-01-15 23:59',
			startPrecision: 'date',
			endPrecision: 'date',
		});
	});

	it('跨年：12月→次年1月，结束缺年份自动进位', () => {
		expect(parseYanyunRange('12月20日10:00～1月5日10:00', '2026-12-01')).toMatchObject({
			start_time: '2026-12-20 10:00',
			end_time: '2027-01-05 10:00',
			startPrecision: 'exact',
			endPrecision: 'exact',
		});
		expect(parseYanyunRange('12月25日版本更新后至1月18日5点期间', '2026-12-19')).toEqual({
			start_time: '2026-12-25 05:00',
			end_time: '2027-01-18 05:00',
			startPrecision: 'anchor',
			endPrecision: 'exact',
		});
		expect(parseYanyunRange('2026年12月25日至1月5日', '2026-12-01')?.end_time).toBe('2027-01-05 23:59');
		expect(parseYanyunRange('1月5日至1月10日', '2026-12-28')).toMatchObject({
			start_time: '2027-01-05 05:00',
			end_time: '2027-01-10 23:59',
		});
	});

	it('次年、版本更新后、维护后、更新后锚点', () => {
		expect(parseYanyunRange('12月25日版本更新后至次年1月8日 5:00:00', '2026-12-24')).toEqual({
			start_time: '2026-12-25 05:00',
			end_time: '2027-01-08 05:00',
			startPrecision: 'anchor',
			endPrecision: 'exact',
		});
		expect(parseYanyunRange('11月6日维护后至11月30日23:59', '2026-11-05')).toMatchObject({
			start_time: '2026-11-06 05:00',
			startPrecision: 'anchor',
			end_time: '2026-11-30 23:59',
		});
		expect(parseYanyunRange('11月6日更新后至11月30日23:59', '2026-11-05')).toMatchObject({
			start_time: '2026-11-06 05:00',
			startPrecision: 'anchor',
		});
		expect(parseYanyunRange('2026年12月25日至2027年2月8日5点期间', '2026-12-20')).toMatchObject({
			start_time: '2026-12-25 05:00',
			startPrecision: 'date',
			end_time: '2027-02-08 05:00',
			endPrecision: 'exact',
		});
	});

	it('24:00 / 24点 → 次日 00:00', () => {
		expect(parseYanyunRange('2026年12月31日10:00至2026年12月31日24:00', '2026-12-01')).toMatchObject({
			start_time: '2026-12-31 10:00',
			end_time: '2027-01-01 00:00',
			endPrecision: 'exact',
		});
		expect(parseYanyunRange('12月30日20:00至12月31日24点', '2026-12-01')).toMatchObject({
			end_time: '2027-01-01 00:00',
			endPrecision: 'exact',
		});
	});

	it('单一日期、只有开始或结束、同日时刻表、维护钟点、无效日期都不产出区间', () => {
		expect(parseYanyunRange('全新套装【斩山君】将于12月11日上线。', '2026-12-10')).toBeNull();
		expect(parseYanyunRange('温馨提示，此优惠价将于12月25日5点结束。', '2026-12-01')).toBeNull();
		expect(parseYanyunRange('活动将于12月25日10:00正式开启。', '2026-12-01')).toBeNull();
		expect(parseYanyunRange('十六巷计划于12月25日5:10-12:00进行不停服维护。', '2026-12-24')).toBeNull();
		expect(parseYanyunRange('2026年12月30日10:00至2026年12月30日10:00', '2026-12-01')).toBeNull();
		expect(parseYanyunRange('2026年2月30日10:00至2026年3月2日10:00', '2026-02-01')).toBeNull();
		expect(parseYanyunRange('12月25日24:30至12月26日1:00', '2026-12-01')).toBeNull();
	});
});

describe('yanyun activity extraction from detail HTML', () => {
	const id = 1324054;

	it('小节级隔离：标题取句内活动名、版本更新后按 05:00 并标注 anchor，banner 取所在小节配图', () => {
		const html = detailHtml({
			title: '12月25日丨清籁限定套装【岁华·碧海流辉】登场',
			date: '2026-12-25',
			banner: '//nie.res.netease.com/r/pic/20261225/c954ba3d.jpg',
			body: `
				<h3>周年纪念限定套装 <strong>【岁华·碧海流辉】</strong></h3>
				<p><img src="https://nie.res.netease.com/r/pic/20261225/other.png" /></p>
				<p>*预研中效果，请以最终上线为准</p>
				<p>今日，便请游侠一同预览——</p>
				<p>12月25日版本更新后至2027年2月8日5点期间，周年限定活动「清籁回响」将限时开启。使用【清籁之音】进行听律……</p>
			`,
		});
		const result = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(id));
		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({
			title: '周年限定活动「清籁回响」',
			start_time: '2026-12-25 05:00',
			end_time: '2027-02-08 05:00',
			startPrecision: 'anchor',
			endPrecision: 'exact',
			banner: 'https://nie.res.netease.com/r/pic/20261225/other.png',
			linkUrl: ARTICLE_URL(id),
			publishDate: '2026-12-25',
			articleTitle: '12月25日丨清籁限定套装【岁华·碧海流辉】登场',
		});
		expect(result[0].id).toMatch(/^yanyun_1324054_[0-9a-f]{8}$/);
		expect(result[0].evidence).toContain('周年限定活动「清籁回响」将限时开启');
		// 标题不是整段正文
		expect(result[0].title.length).toBeLessThan(24);
	});

	it('同一篇多子活动：一句一条，标题用句内实际对象而非错误小节名', () => {
		const html = detailHtml({
			date: '2026-12-24',
			body: `
				<h3>限时联动套装 【枉凝眉】</h3>
				<p>限时联动套装【枉凝眉】将于12月27日至2027年2月1日5点期间限时上线，届时游侠前往「商店」，即可以2580【长鸣珠】购得。</p>
				<h3>「阴阳迷踪步」联动奇术特效 【葬花魂】</h3>
				<p>12月27日至2027年2月1日5点期间，游侠前往「商店」，即可以980【长鸣珠】购得礼包【望春休去】，礼包内含「阴阳迷踪步」联动奇术特效外观【葬花魂】和聊天气泡【雾里红尘】。</p>
				<h3>限时返场活动 【鹤唳清晓】</h3>
				<p>12月25日版本更新后至1月18日5点期间，套装【瑞鹤仙】将开启限时返场。</p>
				<p>10月16日至11月9日5点期间，全新活动【律吕锵鸣】正式开启。</p>
				<p>2026年11月20日至2027年2月3日5点期间，【射虎南山】将作为返场战令外观限时上架。</p>
				<p>12月25日版本更新后至2027年4月2日5点期间，「和鸣·玉振扬音」将开启「黄钟发越」赛季。</p>
				<p>全新武器外观·横刀【星罗·北斗斟浆】、武器外观·陌刀【星罗·太白飞芒】将于2026年12月25日至2027年6月23日5点期间限时上架，原价2个【音玉】。</p>
			`,
		});
		const result = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(id));
		expect(result.map((item) => item.title)).toEqual([
			'限时联动套装【枉凝眉】',
			'礼包【望春休去】',
			'套装【瑞鹤仙】',
			'全新活动【律吕锵鸣】',
			'返场战令外观【射虎南山】',
			'「和鸣·玉振扬音」·「黄钟发越」赛季',
			'全新武器外观·横刀【星罗·北斗斟浆】、武器外观·陌刀【星罗·太白飞芒】',
		]);
		expect(result[0]).toMatchObject({
			start_time: '2026-12-27 05:00',
			end_time: '2027-02-01 05:00',
			startPrecision: 'date',
			endPrecision: 'exact',
		});
		expect(result[1]).toMatchObject({
			start_time: '2026-12-27 05:00',
			end_time: '2027-02-01 05:00',
		});
		expect(result[2]).toMatchObject({
			start_time: '2026-12-25 05:00',
			end_time: '2027-01-18 05:00',
			startPrecision: 'anchor',
		});
		expect(result[5]).toMatchObject({
			start_time: '2026-12-25 05:00',
			end_time: '2027-04-02 05:00',
			startPrecision: 'anchor',
		});
		expect(result[6]).toMatchObject({
			start_time: '2026-12-25 05:00',
			end_time: '2027-06-23 05:00',
			startPrecision: 'date',
			endPrecision: 'exact',
		});
	});

	it('公众号模板：加粗的两行小标题合并，作为无名分句的兜底；缺时间对象仍可提取', () => {
		const html = detailHtml({
			date: '2026-11-05',
			body: `
				<p><strong>全新活动</strong></p>
				<p><strong>【福龟寻乐梦】</strong></p>
				<p><strong>*预研中效果，请以最终上线为准</strong></p>
				<p>磨喝乐商铺分铺应季开启未央大促——特邀客至，觅龟寻乐。</p>
				<p>11月6日至11月30日期间，游侠可在活动中消耗长鸣珠购买「行乐金囊」，用于祈福后有机会获得「福龟」或其他奖励。</p>
				<p>9月19日至10月16日5点期间，游侠前往「商店」，即可分别以60【长鸣珠】购得全新伙伴配饰【岁岁久安】、【四方得意】。</p>
			`,
		});
		const result = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(id));
		expect(result.map((item) => item.title)).toEqual([
			'全新活动【福龟寻乐梦】',
			'全新伙伴配饰【岁岁久安】、【四方得意】',
		]);
		expect(result[0]).toMatchObject({
			start_time: '2026-11-06 05:00',
			end_time: '2026-11-30 23:59',
			startPrecision: 'date',
			endPrecision: 'date',
		});
		expect(result[1]).toMatchObject({
			start_time: '2026-09-19 05:00',
			end_time: '2026-10-16 05:00',
			endPrecision: 'exact',
		});
	});

	it('文章级兜底：清洗标题开头的「12月25日丨」，且不会把整段正文当标题', () => {
		const html = detailHtml({
			title: '12月25日丨清籁限定套装【岁华·碧海流辉】登场',
			date: '2026-12-20',
			body: '<p>在12月25日至12月31日5点期间，游侠可在活动中获得【岁华·碧海流辉】。</p>',
		});
		const result = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(id));
		expect(result).toHaveLength(1);
		expect(result[0].title).toBe('清籁限定套装【岁华·碧海流辉】登场');
		expect(result[0].title).not.toContain('丨');
		expect(result[0].title).not.toContain('游侠可在活动中');
	});

	it('纯图详情直接跳过，返回空数组而不抛错', () => {
		const html = detailHtml({
			title: '12月25日3.0.0版本「惊梦夜泊舟」更新公告',
			date: '2026-12-25',
			banner: '//nie.res.netease.com/r/pic/20261225/maintain-long.jpg',
			body: '<p><img src="https://nie.res.netease.com/r/pic/20261225/second.jpg" /></p><style>.x{color:red}</style>',
		});
		const detail = parseYanyunDetail(html);
		expect(detail.imageOnly).toBe(true);
		expect(detail.textLength).toBe(0);
		expect(detail.banner).toBe('https://nie.res.netease.com/r/pic/20261225/maintain-long.jpg');
		expect(extractYanyunActivitiesFromDetail(detail, ARTICLE_URL(id))).toEqual([]);
	});

	it('噪声：相对日期、时长无限定起点、单一日期、维护、补发、实物周边、通用任务、累充说明都不产出', () => {
		const html = detailHtml({
			title: '周年福利前瞻',
			date: '2026-12-01',
			body: `
				<p>全新套装【斩山君】将于12月11日上线，届时游侠前往「商店」即可购买。</p>
				<p>此外观限时94天上架，支持上下装拆分和染色。</p>
				<p>全新和鸣套装【迢迢离思】将于本周上线，限时上架122天。</p>
				<p>明日更新后，游侠便可深入「华胥林」。</p>
				<p>十六巷计划于2026年12月25日05:10至2026年12月25日12:00进行不停服维护。</p>
				<p>因此，对9月1日-9月24日期间回归的游侠，我们将以邮件形式进行补发。</p>
				<p>本期新品将于11月11日12:00-12月11日12:00期间上架。</p>
				<h3>重阳节日纪念套装【江涵秋影】</h3>
				<p>10月16日至10月23日活动期间，游侠可通过完成任务升级卡牌。</p>
				<p>10月16日至11月9日5点期间，游侠参与「江湖弈」玩法可获得奖励。</p>
				<p>12月25日版本更新后至2027年1月29日5点期间，游侠购买月卡、战令、充值长鸣珠等所有充值行为，均会额外累积【侠鸣之音】。</p>
				<p>温馨提示，此优惠价将于12月25日5点结束，届时将恢复原价。</p>
				<p>全新武器外观·伞【灵鸡一动】将于本周上线，届时游侠前往「商店」购买。</p>
			`,
		});
		expect(extractYanyunActivitiesFromHtml(html, ARTICLE_URL(id))).toEqual([]);
	});

	it('显式时长「起限时 N 天上架」：结束按 N×24h 推算并标注 duration', () => {
		const html = detailHtml({
			date: '2026-12-24',
			body: `
				<p>全新武器外观·盘龙棍【藏音·九霄游龙】将于12月25日起限时360天上架，默认形态可前往「和鸣商店」，以1个【八音窍】兑换获得。</p>
				<p>全新发型【醉流霞】将于11月6日起限时90天上架，届时游侠前往「和鸣商店」。</p>
			`,
		});
		const result = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(id));
		expect(result).toHaveLength(2);
		expect(result[0]).toMatchObject({
			title: '全新武器外观·盘龙棍【藏音·九霄游龙】',
			start_time: '2026-12-25 05:00',
			end_time: '2027-12-20 05:00',
			startPrecision: 'date',
			endPrecision: 'duration',
		});
		expect(result[1]).toMatchObject({
			title: '全新发型【醉流霞】',
			start_time: '2026-11-06 05:00',
			end_time: '2027-02-04 05:00',
			endPrecision: 'duration',
		});
	});

	it('时长 + 版本更新后锚点（限时上架 N 天）', () => {
		const html = detailHtml({
			date: '2026-10-21',
			body: '<p>全新和鸣套装【岁星方朔】将于10月23日版本更新后限时上架80天。</p>',
		});
		const [item] = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(id));
		expect(item).toMatchObject({
			title: '全新和鸣套装【岁星方朔】',
			start_time: '2026-10-23 05:00',
			end_time: '2027-01-11 05:00',
			startPrecision: 'anchor',
			endPrecision: 'duration',
		});
	});

	it('策略可关闭：不输出 anchor 起点，或关闭时长推算', () => {
		const anchorHtml = detailHtml({
			date: '2026-12-25',
			body: '<p>12月25日版本更新后至2027年2月8日5点期间，周年限定活动「清籁回响」将限时开启。</p>',
		});
		expect(extractYanyunActivitiesFromHtml(anchorHtml, ARTICLE_URL(id), { includeAnchoredStarts: false })).toEqual([]);
		const durationHtml = detailHtml({
			date: '2026-12-24',
			body: '<p>全新武器外观·盘龙棍【藏音·九霄游龙】将于12月25日起限时360天上架。</p>',
		});
		expect(extractYanyunActivitiesFromHtml(durationHtml, ARTICLE_URL(id), { includeDurationStarts: false })).toEqual([]);
		expect(DEFAULT_YANYUN_EXTRACT_OPTIONS).toEqual({ includeAnchoredStarts: true, includeDurationStarts: true });
	});

	it('稳定 ID：同一内容重复解析 ID 不变；不同活动 ID 不同', () => {
		const html = detailHtml({
			date: '2026-12-19',
			body: `
				<p>全新绝版发型【明月照雪】将于12月25日版本更新后至2027年1月29日5点期间限时上架。</p>
				<p>12月25日版本更新后至1月18日5点期间，套装【瑞鹤仙】将开启限时返场。</p>
			`,
		});
		const first = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(1323345));
		const second = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(1323345));
		expect(first).toHaveLength(2);
		expect(first.map((item) => item.id)).toEqual(second.map((item) => item.id));
		expect(new Set(first.map((item) => item.id)).size).toBe(2);
		expect(first[0].id).toMatch(/^yanyun_1323345_[0-9a-f]{8}$/);
		expect(first[0].id).not.toBe(first[1].id);
	});
});

describe('yanyun section-aware title-time-image isolation', () => {
	it('每个小节只取本节第一张可用图；同一小节多条活动只第一条带图，不复制 banner', () => {
		const html = detailHtml({
			title: '多商品合集',
			date: '2026-12-24',
			banner: '//nie.res.netease.com/r/pic/20261225/article-header.jpg',
			body: `
				<h3>限时套装【甲】</h3>
				<p><img src="//nie.res.netease.com/r/pic/20261225/a1.png" /></p>
				<p><img src="//nie.res.netease.com/r/pic/20261225/a2.png" /></p>
				<p>限时套装【甲】将于12月27日至2027年1月5日5点期间限时上架。</p>
				<h3>限时发型【乙】</h3>
				<p><img src="//nie.res.netease.com/r/pic/20261225/b1.jpg" /></p>
				<p>限时发型【乙】将于12月27日至2027年1月5日5点期间限时上架。</p>
				<h3>合集小节</h3>
				<p><img src="//nie.res.netease.com/r/pic/20261225/c1.png" /></p>
				<p>活动【丙】将于12月27日至2027年1月5日5点期间限时开启。</p>
				<p>活动【丁】将于12月27日至2027年1月5日5点期间限时开启。</p>
			`,
		});
		const result = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(1400001));
		expect(result.map((item) => [item.title, item.banner])).toEqual([
			['限时套装【甲】', 'https://nie.res.netease.com/r/pic/20261225/a1.png'],
			['限时发型【乙】', 'https://nie.res.netease.com/r/pic/20261225/b1.jpg'],
			['活动【丙】', 'https://nie.res.netease.com/r/pic/20261225/c1.png'],
			['活动【丁】', undefined],
		]);
	});

	it('代词回指用所在小节名兜底，且「此外观」不会被去掉「此外」后变成单字主语', () => {
		const html = detailHtml({
			date: '2026-07-29',
			body: `
				<h3>全新套装【青鳞拂雨】</h3>
				<p><img src="//nie.res.netease.com/r/pic/20260801/qing.png" /></p>
				<p>这一外观将于8月2日0点至8月31日5点限时上架。</p>
				<h3>全新套装【千年有待】</h3>
				<p><img src="//nie.res.netease.com/r/pic/20260801/qian.png" /></p>
				<p>全新联动套装【千年有待】支持上下装拆分和染色。此外观将于8月2日0点至8月31日5点限时上架。</p>
			`,
		});
		const result = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(1309788, '20260801'));
		expect(result.map((item) => [item.title, item.banner])).toEqual([
			['全新套装【青鳞拂雨】', 'https://nie.res.netease.com/r/pic/20260801/qing.png'],
			['全新套装【千年有待】', 'https://nie.res.netease.com/r/pic/20260801/qian.png'],
		]);
	});

	it('清洗主语拖尾，并把产品小节里的玩法试用改题、线下文旅拒绝', () => {
		const html = detailHtml({
			date: '2026-04-29',
			body: `
				<h3>舞绫鼓武器外观【今游梦】</h3>
				<p><img src="//nie.res.netease.com/r/pic/20260429/trial.png" /></p>
				<p>4月30日-6月1日期间，游侠可以在武备新演活动中自由试用「牵丝·翊」武学流派及其配套心法。</p>
				<p>5月1日至5月5日，燕云十六声将携手济南市章丘区清泉城·明水古城度假区与东营市黄河口生态旅游区，开启一场虚实同游的海岱侠旅。</p>
				<p>在4月10日至4月24日期间，【上巳为佳】活动亦将开启，参与活动可获得奖励。</p>
				<p>活动主题套装【颂吉呈祥】预计将于3月27日至4月17日期间限时上架。</p>
			`,
		});
		const result = extractYanyunActivitiesFromHtml(html, ARTICLE_URL(1298503, '20260429'));
		expect(result.map((item) => item.title)).toEqual(['武备新演活动', '【上巳为佳】活动', '活动主题套装【颂吉呈祥】']);
		expect(result.some((item) => item.title.includes('今游梦') || item.evidence.includes('度假区'))).toBe(false);
	});
});

describe('getYanyunEventData (mocked fetch)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	const NOW = new Date('2026-12-28T04:00:00Z'); // 北京时间 2026-12-28 12:00

	it('只抓有限列表页与详情：now 过滤 active/upcoming、剔除 ended；带 UA 与超时 signal', async () => {
		const items = [
			{ id: 1, title: '进行中的活动', day: '12/25' },
			{ id: 2, title: '未开始的活动', day: '12/28' },
			{ id: 3, title: '已经结束的活动', day: '12/20' },
			{ id: 4, title: '此刻结束的活动', day: '12/28' },
		];
		const bodies: Record<number, string> = {
			1: '<p>进行中的活动将于2026年12月25日10:00至2027年1月5日10:00期间限时开启。</p>',
			2: '<p>全新的活动将于2027年1月1日10:00至2027年1月5日10:00期间开启。</p>',
			3: '<p>已经结束的活动将于2026年12月1日10:00至2026年12月27日23:59期间开启。</p>',
			4: '<p>此刻结束的活动将于2026年12月20日10:00至2026年12月28日12:00期间开启。</p>',
		};
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === YANYUN_OFFICIAL_LIST_URL) return htmlResponse(listHtml(items));
			const id = Number(url.match(/37780_(\d+)\.html$/)![1]);
			return htmlResponse(detailHtml({ title: `文章${id}`, date: '2026-12-28', body: bodies[id] }));
		});
		vi.stubGlobal('fetch', fetchMock);

		const result = await getYanyunEventData(NOW);

		expect(result.map((item) => item.title)).toEqual(['进行中的活动', '全新的活动']);
		expect(result.map((item) => item.start_time)).toEqual(['2026-12-25 10:00', '2027-01-01 10:00']);
		expect(result.every((item) => item.linkUrl.startsWith('https://www.yysls.cn/news/official/'))).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1 + items.length);
		for (const call of fetchMock.mock.calls) {
			const init = call[1] as RequestInit;
			expect(init.method).toBe('GET');
			expect(init.signal).toBeInstanceOf(AbortSignal);
			expect(new Headers(init.headers).get('User-Agent')).toContain('Mozilla/5.0');
		}
		expect(YANYUN_FETCH_POLICY.lookbackDays).toBe(45);
		expect(YANYUN_FETCH_POLICY.maxListPages).toBe(2);
		expect(YANYUN_FETCH_POLICY.detailConcurrency).toBe(4);
		expect(YANYUN_FETCH_POLICY.listTimeoutMs).toBe(10_000);
		expect(YANYUN_FETCH_POLICY.detailTimeoutMs).toBe(9_000);
	});

	it('最多 2 个列表页、最多 24 篇详情，不遍历全部历史；只保留 45 天窗口', async () => {
		const makePage = (offset: number) =>
			listHtml(
				Array.from({ length: 12 }, (_, index) => {
					const id = 100 + offset + index;
					return { id, title: `历史套装${id}`, day: index < 6 ? '12/25' : '12/10' };
				}),
			);
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === 'https://www.yysls.cn/news/official/index.html') return htmlResponse(makePage(0));
			if (url === 'https://www.yysls.cn/news/official/index_2.html') return htmlResponse(makePage(12));
			if (/index_\d+\.html$/.test(url)) return htmlResponse(makePage(24));
			const id = Number(url.match(/37780_(\d+)\.html$/)![1]);
			return htmlResponse(
				detailHtml({
					title: `历史套装${id}`,
					date: '2026-12-10',
					body: `<p>全新套装【星罗·历史${id}】将于12月25日10:00至12月31日10:00期间限时上架。</p>`,
				}),
			);
		});
		vi.stubGlobal('fetch', fetchMock);

		const result = await getYanyunEventData(NOW);
		const listUrls = fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.includes('/index'));
		const detailUrls = fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.endsWith('.html') && !url.includes('/index'));
		expect(listUrls).toEqual([
			'https://www.yysls.cn/news/official/index.html',
			'https://www.yysls.cn/news/official/index_2.html',
		]);
		expect(detailUrls).toHaveLength(24);
		expect(detailUrls.some((url) => url.includes('37780_124.html'))).toBe(false);
		expect(result).toHaveLength(24);
	});

	it('窗口内没有候选（列表都早于 45 天）时正常返回 []，不抓详情', async () => {
		const fetchMock = vi.fn(async () => htmlResponse(listHtml([{ id: 1, title: '旧文', day: '10/01' }])));
		vi.stubGlobal('fetch', fetchMock);
		await expect(getYanyunEventData(NOW)).resolves.toEqual([]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('列表 HTTP 非 2xx 抛错', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => htmlResponse('bad gateway', 502)));
		await expect(getYanyunEventData(NOW)).rejects.toThrow(/Yanyun upstream request failed: 502/);
	});

	it('列表模板异常抛错', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => htmlResponse('<html><body>维护页面</body></html>')));
		await expect(getYanyunEventData(NOW)).rejects.toThrow(/missing \.news-list/);
	});

	it('列表超时以 TimeoutError 向上抛', async () => {
		const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
		vi.stubGlobal('fetch', vi.fn(async () => {
			throw timeout;
		}));
		await expect(getYanyunEventData(NOW)).rejects.toMatchObject({ name: 'TimeoutError' });
	});

	it('单条详情超时/非 2xx 时跳过坏条，其余活动照常返回', async () => {
		const items = [
			{ id: 11, day: '12/25' },
			{ id: 12, day: '12/25' },
			{ id: 13, day: '12/25' },
		];
		const timeout = Object.assign(new Error('detail timeout'), { name: 'TimeoutError' });
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === YANYUN_OFFICIAL_LIST_URL) return htmlResponse(listHtml(items));
				if (url.includes('37780_12.html')) throw timeout;
				if (url.includes('37780_13.html')) return htmlResponse('bad gateway', 503);
				return htmlResponse(
					detailHtml({
						title: '文章11',
						date: '2026-12-25',
						body: '<p>全新套装【星罗·存活】将于12月25日10:00至12月31日10:00期间限时上架。</p>',
					}),
				);
			}),
		);
		const result = await getYanyunEventData(NOW);
		expect(result).toHaveLength(1);
		expect(result[0].title).toBe('全新套装【星罗·存活】');
	});

	it('全部详情失败时抛错；详情模板异常也视为失败', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === YANYUN_OFFICIAL_LIST_URL) return htmlResponse(listHtml([{ id: 21, day: '12/25' }, { id: 22, day: '12/25' }]));
				if (url.includes('37780_21.html')) return htmlResponse('gateway timeout', 504);
				return htmlResponse('<html><body><p>template changed</p></body></html>', 200);
			}),
		);
		await expect(getYanyunEventData(NOW)).rejects.toThrow(/Yanyun (upstream request failed: 504|detail template missing)/);
	});

	it('详情并发不超过 4，全部成功时返回全部', async () => {
		const items = Array.from({ length: 8 }, (_, index) => ({ id: 300 + index, day: '12/25' }));
		let active = 0;
		let maxActive = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === YANYUN_OFFICIAL_LIST_URL) return htmlResponse(listHtml(items));
				active += 1;
				maxActive = Math.max(maxActive, active);
				await new Promise((resolve) => setTimeout(resolve, 10));
				active -= 1;
				const id = Number(url.match(/37780_(\d+)\.html$/)![1]);
				return htmlResponse(
					detailHtml({
						title: `文章${id}`,
						date: '2026-12-25',
						body: `<p>全新套装【长生${id}】将于12月25日10:00至12月31日10:00期间限时上架。</p>`,
					}),
				);
			}),
		);
		const result = await getYanyunEventData(NOW);
		expect(result).toHaveLength(8);
		expect(maxActive).toBe(4);
	});

	it('纯图文章在整批中返回 0 条且不报错', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === YANYUN_OFFICIAL_LIST_URL) return htmlResponse(listHtml([{ id: 88, title: '版本更新公告', day: '12/25' }]));
				return htmlResponse(detailHtml({ title: '版本更新公告', date: '2026-12-25', body: '<p><img src="https://nie.res.netease.com/long.jpg" /></p>' }));
			}),
		);
		await expect(getYanyunEventData(NOW)).resolves.toEqual([]);
	});
});
