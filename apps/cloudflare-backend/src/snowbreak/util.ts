import dayjs from 'dayjs';
import { fetchJson, runBatch, TIME_FORMAT } from '@/common';
import { SnowBreakData, SnowBreakListData } from './DataType';

/** 列表请求上限。 */
const LIST_TIMEOUT_MS = 10_000;
/** 单条详情上限，避免一条慢请求拖住整批。 */
const DETAIL_TIMEOUT_MS = 6_000;
/** 详情并发上限，和 FGO、优俊少女保持一致。 */
const DETAIL_CONCURRENCY = 4;

export const matchTime = (html: string, timeCalibrationVal: number) => {
	let reg = /\d{1,2}月\d{1,2}日.+-.*\d{1,2}月\d{1,2}日\s*\d{2}:\d{2}/gm;
	let sec_reg = /\d{1,2}月\d{1,2}日\s*(\d{1,2}:\d{1,2})?/g;
	const publishTime = dayjs(timeCalibrationVal);
	return html
		.match(reg)
		?.map((time) => time.match(sec_reg))
		.filter((item) => !!item)
		.map((arr) => {
			let [start_time, end_time] = arr.map((time) => {
				if (!time.includes(':')) {
					time += ' 04:00';
				}
				let tmp = dayjs(time, 'M D HH:mm', 'zh-cn').year(publishTime.year());
				if (publishTime.diff(tmp, 'month') > 2) {
					tmp = tmp.add(1, 'year');
				}
				return tmp;
			});
			if (start_time.isAfter(end_time)) {
				end_time = end_time.add(1, 'year');
			}
			return {
				start_time: start_time.format(TIME_FORMAT),
				end_time: end_time.format(TIME_FORMAT),
			};
		});
};

const getSnowBreakEventData = async (eventsUrl: string) => {
	const list = (
		await fetchJson<SnowBreakListData>(eventsUrl, {
			signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
		})
	).data.list;
	const jobs = list.map((item) => ({
		item,
		url: `https://www.cbjq.com/api.php?op=search_api&action=get_article_detail&catid=${item.catid}&id=${item.id}`,
	}));

	const { values } = await runBatch({
		items: jobs,
		concurrency: DETAIL_CONCURRENCY,
		mapper: async ({ item, url }) => {
			const { data } = await fetchJson<SnowBreakData>(url, {
				signal: AbortSignal.timeout(DETAIL_TIMEOUT_MS),
			});
			const detail = data[0];
			if (!detail) return null;
			return { listItem: item, detail };
		},
		label: 'SnowBreak',
		idOf: ({ item }) => item.id,
	});

	const data = values
		.map((entry) => {
			if (!entry) return null;
			const { listItem, detail } = entry;
			const { content, url, inputtime } = detail;
			let publishTime = inputtime.length === 10 ? +inputtime * 1000 : +inputtime;
			const times = matchTime(content, publishTime);
			if (!times) return null;
			return {
				...listItem,
				...times[0],
				times: times.length > 1,
				publishTime: dayjs(publishTime).format(TIME_FORMAT),
				linkUrl: url,
				banner: listItem.thumb,
			};
		})
		.filter((item): item is NonNullable<typeof item> => item !== null);
	return data;
};

export { getSnowBreakEventData };
