import { describe, expect, it } from 'vitest'
import { getCacheTtl } from '@/common/cache-policy'
import { edgeCacheKey } from '@/common/edge-cache'

describe('getCacheTtl', () => {
  it('单次上游的轻接口取 300s', () => {
    for (const route of ['zzz', 'endfield', 'genshin', 'starrail', 'ba', 'ba-jp', 'nikke', 'cbjq', 'nte', 'pcr']) {
      expect(getCacheTtl(route), route).toBe(300)
    }
  })

  it('重接口取 900s（与原 L2 的陈旧上界一致）', () => {
    for (const route of ['fgo', 'umamusume', 'ak', 'mc', 'pns']) {
      expect(getCacheTtl(route), route).toBe(900)
    }
  })

  it('iCal 与未知路由完全不缓存', () => {
    for (const route of ['ics', 'ics/fgo', 'not-a-route', '']) {
      expect(getCacheTtl(route), route).toBe(0)
    }
  })

  it('只有精确匹配的路径才缓存，不做前缀匹配', () => {
    expect(getCacheTtl('zzz/extra')).toBe(0)
    expect(getCacheTtl('fgo-')).toBe(0)
  })
})

describe('edgeCacheKey', () => {
  it('忽略 query string，避免 cachebust 参数产生无限缓存条目', () => {
    const withQuery = edgeCacheKey(new Request('https://x.test/zzz?cb=123'))
    const plain = edgeCacheKey(new Request('https://x.test/zzz'))
    expect(withQuery.url).toBe('https://cache-key.x.test/__cache/zzz')
    expect(plain.url).toBe(withQuery.url)
  })
})
