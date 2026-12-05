/**
 * 每个路由一行：edge = Workers Cache TTL（秒），redis = Redis L2 TTL（秒）。
 * 没列出的路径完全不缓存；ics 由 ical 模块自己管（KV + ETag）。
 *
 * 规则：冷路径 < 1s 只写 edge；> 1s 或自带 N+1 才加 redis，
 * 且 edge 必须短于 redis，否则两层同时过期，Redis 等于没用。
 */
export interface CachePolicy {
	edge: number;
	redis?: number;
}

const NO_CACHE: CachePolicy = { edge: 0 };

const POLICIES: Record<string, CachePolicy> = {
	// ── 只走 L1：单次上游，冷路径 ≤ 1s ──
	zzz: { edge: 300 },
	endfield: { edge: 300 },
	genshin: { edge: 300 },
	starrail: { edge: 300 },
	ba: { edge: 300 },
	'ba-jp': { edge: 300 },
	nikke: { edge: 300 },
	cbjq: { edge: 300 },
	nte: { edge: 300 },
	pcr: { edge: 300 },

	// ── L1 + L2：冷路径 > 1s，或列表之后还要逐条取详情 ──
	fgo: { edge: 60, redis: 900 },
	umamusume: { edge: 60, redis: 900 },
	ak: { edge: 60, redis: 900 },
	mc: { edge: 60, redis: 900 },
	pns: { edge: 60, redis: 900 },
};

export const getCachePolicy = (path: string): CachePolicy => {
	if (path === 'ics' || path.startsWith('ics/')) return NO_CACHE;
	return POLICIES[path] ?? NO_CACHE;
};
