import { describe, expect, it, vi } from 'vitest'
import { edgeCacheKey, staleCacheKey, withStaleFallback } from '@/common/edge-cache'
import { storeCache } from '@/common'

const fakeCache = (stale?: Response) =>
  ({ match: vi.fn(async () => stale) }) as unknown as Cache & { match: ReturnType<typeof vi.fn> }

const errorResponse = () =>
  new Response(JSON.stringify({ status: 500, error: 'upstream 522' }), {
    status: 500,
    headers: { 'content-type': 'application/json' },
  })

describe('staleCacheKey', () => {
  it('与正常 key 分开，且忽略 query string', () => {
    const a = staleCacheKey(new Request('https://x.test/zzz?cb=1'))
    const b = staleCacheKey(new Request('https://x.test/zzz'))
    expect(a.url).toBe('https://cache-key.x.test/__stale/zzz')
    expect(a.url).toBe(b.url)
  })
})

describe('edgeCacheKey', () => {
  it('使用独立前缀，避免与当前请求 URL 冲突', () => {
    const a = edgeCacheKey(new Request('https://x.test/zzz?cb=1'))
    const b = edgeCacheKey(new Request('https://x.test/zzz'))

    expect(a.url).toBe('https://cache-key.x.test/__cache/zzz')
    expect(a.url).toBe(b.url)
    expect(a.url).not.toBe('https://x.test/zzz')
    expect(a.url).not.toBe(staleCacheKey(new Request('https://x.test/zzz')).url)
  })
})

describe('withStaleFallback', () => {
  it('上游 5xx 且有上次成功的副本时，返回副本并标记 STALE', async () => {
    const cache = fakeCache(
      new Response('{"code":200,"data":[]}', {
        headers: { 'content-type': 'application/json' },
      }),
    )

    const result = await withStaleFallback(
      errorResponse(),
      new Request('https://x.test/zzz'),
      cache,
    )

    expect(result.status).toBe(200)
    expect(result.headers.get('Cache-Status')).toBe('STALE')
    expect(await result.text()).toBe('{"code":200,"data":[]}')
  })

  it('没有副本时原样返回 5xx', async () => {
    const original = errorResponse()
    const result = await withStaleFallback(
      original,
      new Request('https://x.test/zzz'),
      fakeCache(undefined),
    )

    expect(result).toBe(original)
    expect(result.status).toBe(500)
  })

  it('2xx 不查缓存', async () => {
    const cache = fakeCache(new Response('ignored'))
    const ok = new Response('{"code":200,"data":[]}', { status: 200 })

    const result = await withStaleFallback(ok, new Request('https://x.test/zzz'), cache)

    expect(result).toBe(ok)
    expect(cache.match).not.toHaveBeenCalled()
  })
})

describe('storeCache', () => {
  it('handler 抛 5xx 时返回 stale 副本，接线不会被 finally 链丢掉', async () => {
    const stale = new Response('{"code":200,"data":[]}', {
      headers: { 'content-type': 'application/json' },
    })
    const cache = { match: vi.fn(async () => stale), put: vi.fn(async () => {}) }
    vi.stubGlobal('caches', { default: cache })

    const request = new Request('https://x.test/zzz') as any
    const response = new Response('{"status":500,"error":"upstream 522"}', {
      status: 500,
      headers: { 'content-type': 'application/json' },
    })
    const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as any

    const result = await storeCache(response, request, {} as any, ctx)

    expect(result.status).toBe(200)
    expect(result.headers.get('Cache-Status')).toBe('STALE')
    vi.unstubAllGlobals()
  })

  it('空 data 数组不写缓存（避免上游瞬断把空结果固化）', async () => {
    const cache = { match: vi.fn(async () => undefined), put: vi.fn(async () => {}) }
    vi.stubGlobal('caches', { default: cache })

    const request = new Request('https://x.test/fgo') as any
    request._cacheStatus = 'MISS'
    const response = new Response('{"code":200,"data":[]}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
    const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as any

    const result = await storeCache(response, request, {} as any, ctx)

    // 早退不替换响应（与其它“不缓存”分支一致，由 finally 链保留原响应）
    expect(result).toBeUndefined()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(cache.put).not.toHaveBeenCalled()
    expect(ctx.waitUntil).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
