import { describe, expect, it } from 'vitest'
import { getCacheTtl } from '@/common/cache-policy'
import { workerCacheKey } from '@/common/edge-cache'

describe('getCacheTtl', () => {
  it('单次上游的轻接口取 300s', () => {
    for (const route of ['zzz', 'genshin', 'starrail', 'ba', 'ba-jp', 'nikke', 'cbjq', 'nte', 'pcr']) {
      expect(getCacheTtl(route), route).toBe(300)
    }
  })

  it('图片代理进入边缘缓存，但 ics 仍然旁路', () => {
    expect(getCacheTtl('gamekee-img')).toBe(86400)
    expect(getCacheTtl('mihoyo-img')).toBe(86400)
    expect(getCacheTtl('ics/fgo')).toBe(0)
  })

  it('endfield 按小时级轮询客户端对齐到 900s', () => {
    expect(getCacheTtl('endfield')).toBe(900)
  })

  it('重接口取 900s（与原 L2 的陈旧上界一致）', () => {
    for (const route of ['fgo', 'umamusume', 'naruto', 'yanyun', 'ak', 'mc', 'pns']) {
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

describe('workerCacheKey', () => {
  it('只保留 pathname，忽略 query 与 host', () => {
    const withQuery = workerCacheKey(new Request('https://x.test/zzz?cb=123'))
    const plain = workerCacheKey(new Request('https://y.test/zzz'))
    expect(withQuery).toBe('/zzz')
    expect(withQuery).toBe(plain)
  })
})
