import { CFArgs } from '@/router';
import dayjs from 'dayjs';
import { IRequest, ResponseHandler } from 'itty-router';
import { withHeader } from './edge-cache';

export { runBatch } from './batch';
export type { BatchFailure, BatchOptions, BatchResult } from './batch';
export { fetchJson, fetchUpstream } from './http';
export { createImageProxyHandler } from './image-proxy';
export type { ImageProxyOptions } from './image-proxy';
export {
	cacheLayerOf,
	applyImageCachePolicy,
	applyWorkerCachePolicy,
	EDGE_CACHE_CONTROL_HEADER,
	shouldUseWorkerCache,
	STALE_IF_ERROR_SECONDS,
	withHeader,
	workerCacheKey,
} from './edge-cache';

export declare interface CalendarActivityResult {
	code: number;
	msg?: string;
	data: {
		id: number | string;
		title?: string;
		start_time: string;
		end_time: string;
		banner?: string;
		content?: string;
		range?: string;
		isEnd?: boolean;
		linkUrl?: string;
		[key: string]: any;
	}[];
}

export const TIME_FORMAT = 'YYYY-MM-DD HH:mm';

/**
 * 确定性活动 ID —— iCal 订阅 UID 稳定性的前置条件。
 *
 * 同一活动（gameKey + 上游 id + 标题）必须始终生成相同 id，
 * 绝不使用随机数 / 当前时间戳 / 数组下标兜底（见 docs/research/ical-feasibility.md §5.2：
 * 随机/时间戳 id 会导致订阅客户端每次刷新复制出一整套新事件）。
 *
 * 设计要点：
 * - 标题参与 hash：上游存在同 entryId 的多条活动（鸣潮实测 id 重复）、
 *   以及缺失 entryId 的条目（战双实测），标题能把它们区分开。
 * - 标题做空白符归一化（含全角空格），避免上游微调排版导致 id 漂移。
 * - 用同步 FNV-1a 而非 crypto.subtle：后者是异步 API，无法在同步 map 回调中使用；
 *   该实现与 docs/research/prototype/ics.mjs 中已验证的 makeUid 保持一致。
 */
export const stableId = (
	gameKey: string,
	upstreamId: number | string | null | undefined,
	title: string,
): string => {
	const normalizeTitle = (s: string) =>
		s.replace(/\s+/g, ' ').replace(/\u3000/g, ' ').trim().toLowerCase();
	const raw = `${gameKey}:${upstreamId ?? ''}:${normalizeTitle(String(title ?? ''))}`;
	let h = 0x811c9dc5;
	for (let i = 0; i < raw.length; i++) {
		h ^= raw.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return `${gameKey}_${h.toString(16).padStart(8, '0')}`;
};

export const getShanghaiDate = (date?: dayjs.ConfigType) => dayjs(date).tz('Asia/Shanghai');

export const logger: ResponseHandler = (response, request) => {
	console.log(response.body, request.url, 'at', new Date().toLocaleString());
};

/**
 * 排查用：把 **接入** 节点回给客户端，省得再去切 CF-RAY。
 *
 * 注意这不是执行位置：开启 Smart Placement 后，`request.cf.colo` 仍然是
 * 请求进入 Cloudflare 网络的节点，Worker 实际在哪执行由响应的 `Cf-Placement`
 * 给出（该值由平台添加，Worker 内部拿不到，所以不在这里转发）。
 */
export const edgeInfo: ResponseHandler<Response, IRequest, CFArgs> = (res, req) => {
	const ingress = (req as any).cf?.colo ?? 'unknown';
	return withHeader(res, 'X-Edge-Ingress', ingress);
};
