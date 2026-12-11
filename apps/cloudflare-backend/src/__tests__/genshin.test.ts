import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	buildGenshinContentUrl,
	enrichGenshinActivities,
	extractActivityWindow,
	getGenshinCalendarPayload,
} from '../genshin/announcement';
import type { GenshinAnnRow } from '../genshin/announcement';
import { buildGameCalendar } from '../ical';

const row = (overrides: Partial<GenshinAnnRow> = {}): GenshinAnnRow => ({
	ann_id: 3364,
	title: '「地脉移涌」活动',
	start_time: '2026-12-05 12:00:00',
	end_time: '2026-12-14 03:59:59',
	...overrides,
});

describe('Genshin getAnnContent enrichment', () => {
	it('从实体转义的正文里提取活动时间', () => {
		const content =
			'<p>〓活动时间〓</p><p>&lt;t class="t_lc"&gt;2026/12/07 04:00&lt;/t&gt; ~ &lt;t class="t_lc"&gt;2026/12/14 03:59&lt;/t&gt;</p>';

		expect(extractActivityWindow(content)).toEqual({
			start: '2026-12-07 04:00:00',
			end: '2026-12-14 03:59:00',
		});
	});

	it('识别祈愿时间，并跳过没有日期的活动期间段落', () => {
		const content =
			'活动期间，旅行者可以在活动祈愿中获得更多角色与武器。〓祈愿介绍〓祈愿时间 2026/11/24 18:00 ~ 2026/12/15 14:59';

		expect(extractActivityWindow(content)).toEqual({
			start: '2026-11-24 18:00:00',
			end: '2026-12-15 14:59:00',
		});
	});

	it('没有两个绝对日期时返回 null', () => {
		expect(extractActivityWindow('活动时间：4.7版本持续期间')).toBeNull();
		expect(extractActivityWindow('活动时间 2026/12/07 04:00 起')).toBeNull();
	});

	it('同一正文出现多个不同时间窗时视为歧义并拒绝', () => {
		const content =
			'活动时间 2026/12/01 10:00 ~ 2026/12/02 10:00 活动期间 2026/12/03 10:00 ~ 2026/12/04 10:00';

		expect(extractActivityWindow(content)).toBeNull();
	});

	it('用 B 的活动时间覆盖 A 的展示期', () => {
		const contentRows = [
			{
				ann_id: 3364,
				content: '〓活动时间〓 2026/12/07 04:00 ~ 2026/12/14 03:59',
			},
		];
		const result = enrichGenshinActivities([row()], contentRows);

		expect(result.stats).toEqual({
			total: 1,
			overridden: 1,
			rejected: 0,
			missingContent: 0,
		});
		expect(result.rows[0]).toMatchObject({
			start_time: '2026-12-07 04:00:00',
			end_time: '2026-12-14 03:59:00',
			time_source: 'content',
		});
	});

	it('偏离 A 超过 14 天时拒绝覆盖', () => {
		const contentRows = [
			{
				ann_id: 3364,
				content: '〓活动时间〓 2026/11/01 04:00 ~ 2026/11/02 03:59',
			},
		];
		const result = enrichGenshinActivities([row()], contentRows);

		expect(result.stats.overridden).toBe(0);
		expect(result.stats.rejected).toBe(1);
		expect(result.rows[0]).toMatchObject({
			start_time: '2026-12-05 12:00:00',
			time_source: 'list',
		});
	});

	it('B 缺失时保持 A 原样', () => {
		const result = enrichGenshinActivities([row()], []);

		expect(result.stats.missingContent).toBe(1);
		expect(result.rows[0]).toMatchObject({
			start_time: '2026-12-05 12:00:00',
			time_source: 'list',
		});
	});

	it('校准后的时间能进入 iCal 的 UTC 输出', () => {
		const contentRows = [
			{
				ann_id: 3364,
				content: '〓活动时间〓 2026/12/07 04:00 ~ 2026/12/14 03:59',
			},
		];
		const { rows } = enrichGenshinActivities([row()], contentRows);
		const result = buildGameCalendar('genshin', { list: rows }, new Date('2026-12-06T00:00:00Z'));

		expect(result.eventCount).toBe(1);
		expect(result.text).toContain('DTSTART:20261206T200000Z');
		expect(result.text).toContain('DTEND:20261213T195900Z');
	});

	it('从列表 URL 推导正文 URL', () => {
		const listUrl =
			'https://hk4e-api.mihoyo.com/common/hk4e_cn/announcement/api/getAnnList?game=hk4e&game_biz=hk4e_cn';

		expect(buildGenshinContentUrl(listUrl)).toBe(
			'https://hk4e-api.mihoyo.com/common/hk4e_cn/announcement/api/getAnnContent?game=hk4e&game_biz=hk4e_cn',
		);
		expect(() => buildGenshinContentUrl('https://example.com/list')).toThrow();
	});
});

describe('getGenshinCalendarPayload', () => {
	const listUrl = 'https://x.test/getAnnList?game=hk4e';
	const listBody = {
		retcode: 0,
		data: { list: [{ type_id: 1, type_label: '活动公告', list: [row()] }] },
	};
	const contentBody = {
		retcode: 0,
		data: {
			list: [{ ann_id: 3364, content: '〓活动时间〓 2026/12/07 04:00 ~ 2026/12/14 03:59' }],
		},
	};
	const jsonResponse = (body: unknown) =>
		new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('正文可用时用正文时间校准列表', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) =>
				String(input).includes('getAnnContent')
					? jsonResponse(contentBody)
					: jsonResponse(listBody),
			),
		);

		const group = await getGenshinCalendarPayload(listUrl);

		expect(group.list).toHaveLength(1);
		expect(group.list[0]).toMatchObject({
			start_time: '2026-12-07 04:00:00',
			time_source: 'content',
		});
	});

	it('contentRetries=0 时正文只请求一次，失败后回退列表', async () => {
		let contentCalls = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				if (String(input).includes('getAnnContent')) {
					contentCalls += 1;
					return new Response('error code: 522', { status: 522 });
				}
				return jsonResponse(listBody);
			}),
		);

		const group = await getGenshinCalendarPayload(listUrl, {
			contentTimeoutMs: 500,
			contentRetries: 0,
		});

		expect(contentCalls).toBe(1);
		expect(group.list[0]).toMatchObject({
			start_time: '2026-12-05 12:00:00',
			time_source: 'list',
		});
	});

	it('默认重试一次（共 2 次正文请求）', async () => {
		let contentCalls = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				if (String(input).includes('getAnnContent')) {
					contentCalls += 1;
					return new Response('error code: 522', { status: 522 });
				}
				return jsonResponse(listBody);
			}),
		);

		await getGenshinCalendarPayload(listUrl);

		expect(contentCalls).toBe(2);
	});

	it('列表失败时抛错（不返回空日历）', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) =>
				String(input).includes('getAnnContent')
					? jsonResponse(contentBody)
					: new Response('error code: 522', { status: 522 }),
			),
		);

		await expect(getGenshinCalendarPayload(listUrl)).rejects.toThrow(/522/);
	});
});
