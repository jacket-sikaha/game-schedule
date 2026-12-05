import { describe, expect, it } from 'vitest'
import { getCachePolicy } from '@/common/cache-policy'
import { edgeCacheKey } from '@/common/edge-cache'

describe('getCachePolicy', () => {
  it('单次上游的轻接口只走 Workers Cache，不碰 Redis', () => {
    for (const route of ['zzz', 'endfield', 'genshin', 'starrail', 'ba', 'ba-jp', 'nikke', 'cbjq', 'nte', 'pcr']) {
      const policy = getCachePolicy(route)
      expect(policy.edge, route).toBeGreaterThan(0)
      expect(policy.redis, route).toBeUndefined()
    }
  })

  it('重接口保留 Redis L2，且 L1 的 TTL 必须短于 L2', () => {
    for (const route of ['fgo', 'umamusume', 'ak', 'mc', 'pns']) {
      const policy = getCachePolicy(route)
      expect(policy.redis, route).toBeGreaterThan(0)
      expect(policy.edge, route).toBeGreaterThan(0)
      // 否则两层同时过期，Redis 等于没用
      expect(policy.edge, route).toBeLessThan(policy.redis!)
    }
  })

  it('iCal 与未知路由完全不进入缓存中间件', () => {
    for (const route of ['ics', 'ics/fgo', 'not-a-route', '']) {
      expect(getCachePolicy(route), route).toEqual({ edge: 0 })
    }
  })
})

describe('edgeCacheKey', () => {
  it('忽略 query string，避免 cachebust 参数产生无限缓存条目', () => {
    const withQuery = edgeCacheKey(new Request('https://x.test/zzz?cb=123'))
    const plain = edgeCacheKey(new Request('https://x.test/zzz'))
    expect(withQuery.url).toBe('https://x.test/zzz')
    expect(plain.url).toBe(withQuery.url)
  })
})
