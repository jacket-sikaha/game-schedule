import { describe, expect, it } from 'vitest'
import {
  applyWorkerCachePolicy,
  EDGE_CACHE_CONTROL_HEADER,
  shouldUseWorkerCache,
  STALE_IF_ERROR_SECONDS,
  STALE_WHILE_REVALIDATE_SECONDS,
  workerCacheKey,
} from '@/common/edge-cache'

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })

describe('workerCacheKey', () => {
  it('忽略 query string，避免 cachebust 参数产生无限缓存条目', () => {
    const withQuery = workerCacheKey(new Request('https://x.test/zzz?cb=123'))
    const plain = workerCacheKey(new Request('https://x.test/zzz'))
    expect(withQuery).toBe('/zzz')
    expect(plain).toBe(withQuery)
  })
})

describe('shouldUseWorkerCache', () => {
  it('只让策略表内的 GET/HEAD 进入缓存 entrypoint', () => {
    expect(shouldUseWorkerCache(new Request('https://x.test/zzz'))).toBe(true)
    expect(shouldUseWorkerCache(new Request('https://x.test/zzz?cb=1'))).toBe(true)
    expect(shouldUseWorkerCache(new Request('https://x.test/zzz', { method: 'HEAD' }))).toBe(true)
  })

  it('非 GET/HEAD、非策略路径和 iCal 一律绕过缓存', () => {
    expect(shouldUseWorkerCache(new Request('https://x.test/zzz', { method: 'POST' }))).toBe(false)
    expect(shouldUseWorkerCache(new Request('https://x.test/ics/fgo'))).toBe(false)
    expect(shouldUseWorkerCache(new Request('https://x.test/unknown'))).toBe(false)
    expect(shouldUseWorkerCache(new Request('https://x.test/zzz/extra'))).toBe(false)
  })
})

describe('applyWorkerCachePolicy', () => {
  it('轻接口成功响应：浏览器 max-age=0，边缘 300s + SWR + 24h stale-if-error', async () => {
    const body = '{"code":200,"data":[{"id":1}]}'
    const response = new Response(body, {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })

    const result = await applyWorkerCachePolicy(response, new Request('https://x.test/zzz?cb=1'))

    expect(result).toBe(response)
    expect(result.headers.get('Cache-Control')).toBe('public, max-age=0')
    expect(result.headers.get(EDGE_CACHE_CONTROL_HEADER)).toBe(
      `public, max-age=300, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}, stale-if-error=${STALE_IF_ERROR_SECONDS}`,
    )
    expect(result.headers.get(EDGE_CACHE_CONTROL_HEADER)).not.toMatch(/s-maxage|must-revalidate|proxy-revalidate/)
    expect(await result.text()).toBe(body)
  })

  it('重接口使用 900s 边缘 TTL', async () => {
    const result = await applyWorkerCachePolicy(
      jsonResponse({ code: 200, data: [{ id: 1 }] }),
      new Request('https://x.test/fgo'),
    )

    expect(result.headers.get(EDGE_CACHE_CONTROL_HEADER)).toContain('max-age=900')
    expect(result.headers.get(EDGE_CACHE_CONTROL_HEADER)).toContain(
      `stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}`,
    )
  })

  it('空 data 数组显式 no-store，避免固化空日历', async () => {
    const response = jsonResponse({ code: 200, data: [] })
    const result = await applyWorkerCachePolicy(response, new Request('https://x.test/fgo'))

    expect(result.headers.get('Cache-Control')).toBe('no-store')
    expect(result.headers.get(EDGE_CACHE_CONTROL_HEADER)).toBeNull()
    expect(await result.text()).toBe('{"code":200,"data":[]}')
  })

  it('500 响应显式 no-store', async () => {
    const response = jsonResponse({ status: 500, error: 'upstream 522' }, 500)
    const result = await applyWorkerCachePolicy(response, new Request('https://x.test/zzz'))

    expect(result.headers.get('Cache-Control')).toBe('no-store')
    expect(result.headers.get(EDGE_CACHE_CONTROL_HEADER)).toBeNull()
  })

  it('非 JSON 与损坏 JSON 都显式 no-store，避免启发式缓存 2 小时', async () => {
    const textResponse = new Response('plain text', {
      headers: { 'content-type': 'text/plain' },
    })
    const textResult = await applyWorkerCachePolicy(textResponse, new Request('https://x.test/zzz'))
    expect(textResult.headers.get('Cache-Control')).toBe('no-store')

    const brokenResponse = new Response('{broken', {
      headers: { 'content-type': 'application/json' },
    })
    const brokenResult = await applyWorkerCachePolicy(brokenResponse, new Request('https://x.test/zzz'))
    expect(brokenResult.headers.get('Cache-Control')).toBe('no-store')
  })

  it('非 GET/HEAD 的已知路径也标 no-store', async () => {
    const result = await applyWorkerCachePolicy(
      jsonResponse({ code: 200, data: [{ id: 1 }] }),
      new Request('https://x.test/zzz', { method: 'POST' }),
    )

    expect(result.headers.get('Cache-Control')).toBe('no-store')
    expect(result.headers.get(EDGE_CACHE_CONTROL_HEADER)).toBeNull()
  })

  it('ics/* 保留自己的 Cache-Control / ETag，不被缓存策略改写', async () => {
    const response = new Response('BEGIN:VCALENDAR', {
      headers: {
        'content-type': 'text/calendar; charset=utf-8',
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=21600',
        ETag: 'W/"abc"',
      },
    })

    const result = await applyWorkerCachePolicy(response, new Request('https://x.test/ics/fgo'))

    expect(result).toBe(response)
    expect(result.headers.get('Cache-Control')).toBe(
      'public, max-age=300, stale-while-revalidate=21600',
    )
    expect(result.headers.get('ETag')).toBe('W/"abc"')
    expect(result.headers.get(EDGE_CACHE_CONTROL_HEADER)).toBeNull()
  })
})
