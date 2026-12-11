import dayjs from 'dayjs';
import { FGOData } from './DataType';
import * as cheerio from 'cheerio';
import { fetchUpstream, runBatch, TIME_FORMAT } from '@/common';

/** 详情并发上限：避免一次性打满上游，同时把单条慢请求隔离。 */
const DETAIL_CONCURRENCY = 4;
/** 单条详情上限：正常都在 1s 内，超过 8s 基本就是上游卡住。 */
const DETAIL_TIMEOUT_MS = 8_000;
const LIST_TIMEOUT_MS = 10_000;

// cf worker的node环境更特别一些，jsdom所需要的node依赖和worker不完全兼容
// cheerio
const getImgBanner = (htmlStr: string) => {
	try {
		const $ = cheerio.load(htmlStr);
		return $('img').attr('src');
	} catch (error) {
		return undefined;
	}
};

export const html2Str = (htmlStr: string) => {
	return cheerio.load(htmlStr, null, false).text();
};
const getFGOEventList = async (eventsUrl: string) => {
	try {
		const res = await fetchUpstream(eventsUrl, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
		const { data } = (await res.json()) as { data: FGOData[] };
		return data
			.filter((obj: FGOData) => obj.title.indexOf('维护公告') === -1 && obj.title.indexOf('概率公示') === -1)
			.map((obj: FGOData) => ({
				detail: `${eventsUrl}`,
				linkUrl: `https://game.bilibili.com/fgo/news.html#!news/1/1/${obj.id}`,
				activityId: obj.id,
			}));
	} catch (error) {
		return [];
	}
};

const getFGOEventDetail = async (url: string, linkUrl: string, activityId: number) => {
	const res = await fetchUpstream(url, {
		method: 'POST',
		body: JSON.stringify({ activityId }),
		headers: {
			'Content-Type': 'application/json',
		},
		signal: AbortSignal.timeout(DETAIL_TIMEOUT_MS),
	});
	if (!res.ok) {
		const error = new Error(`FGO detail request failed: ${res.status}`) as Error & { status?: number };
		error.status = res.status;
		throw error;
	}
	const data = ((await res.json()) as { data: FGOData }).data;

	// 解析失败（没有活动时间、结构不符）不算请求失败，按“跳过”处理
	try {
		const temp = html2Str(data.content).match(/[0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日.+?[～~].+?为止/gm);
		const banner = getImgBanner(data.content);
		if (!temp) return null;
		let [start_time, end_time] = temp[0].split(/[～~]/).map((time) => {
			if (!time.includes(':')) {
				time += ' 4:00';
			}
			return dayjs(time, ['YYYY M D H:mm', 'M D H:mm'], 'zh-cn');
		});
		end_time = end_time.year(start_time.year());
		if (start_time.isAfter(end_time)) {
			end_time = end_time.add(1, 'year');
		}
		return {
			...data,
			content: temp[0],
			start_time: start_time.format(TIME_FORMAT),
			end_time: end_time.format(TIME_FORMAT),
			banner,
			linkUrl,
		};
	} catch {
		return null;
	}
};

const getFGOEventWithDetailTime = async (eventsUrl: string) => {
	const events = await getFGOEventList(eventsUrl);
	const { values } = await runBatch({
		items: events,
		concurrency: DETAIL_CONCURRENCY,
		mapper: (job) => getFGOEventDetail(job.detail, job.linkUrl, job.activityId),
		label: 'FGO',
		idOf: (job) => job.activityId,
	});

	// null 表示“没有解析出活动时间”，属于业务跳过，不是请求失败
	return values.filter((item) => item !== null);
};

export { getFGOEventWithDetailTime, getImgBanner };
