/**
 * 每个路由一行：Workers Cache 的 TTL（秒）。没列出的路径完全不缓存。
 * `ics/*` 由 ical 模块自己管（KV + ETag），这里一律返回 0。
 *
 * 为什么没有 L2：Redis 在 ap-east-1，而 Worker 常在 AMS/BOS/ATL，
 * 单条命令要付约 190ms 的跨洲 RTT，而边缘缓存命中只要 10–12ms。
 * 在两层陈旧度相同的前提下（edge 命中不回填、L2 也不回填），edge 全面更优，
 * 跨 colo 共享的收益不足以支撑一条跨洲依赖。测量与论证见
 * docs/knowledge-base/01-Engineering/caching-strategy.md。
 */
const TTL_SECONDS: Record<string, number> = {
	// 单次上游，冷路径 ≤ 1s
	zzz: 300,
	endfield: 900,
	genshin: 300,
	starrail: 300,
	ba: 300,
	'ba-jp': 300,
	nikke: 300,
	cbjq: 300,
	nte: 300,
	pcr: 300,

	// 重接口：原来是 edge 60s + Redis 900s，实际陈旧上界本来就是 900s，
	// 所以这里直接取 900s，去掉 Redis 后新鲜度契约不变。
	fgo: 900,
	umamusume: 900,
	naruto: 900,
	yanyun: 900,
	ak: 900,
	mc: 900,
	pns: 900,
	'gamekee-img': 86_400,
	'mihoyo-img': 86_400,
};

/** 返回该路径的边缘缓存 TTL（秒），0 表示不走缓存。 */
export const getCacheTtl = (path: string): number => {
	if (path === 'ics' || path.startsWith('ics/')) return 0;
	return TTL_SECONDS[path] ?? 0;
};
