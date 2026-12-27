import { afterEach, describe, expect, it, vi } from 'vitest'
import { router } from '@/router'

const env = {} as Env
const createContext = () => ({}) as unknown as ExecutionContext

describe('GET /gamekee-img', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('仅允许 Gamekee 图片域名，拒绝任意 URL 代理', async () => {
    const blockedHost = new Request(
      'https://x.test/gamekee-img?url=https%3A%2F%2Fexample.com%2Fa.jpg',
    )
    const response = await router.fetch(blockedHost, env, createContext())
    expect(response.status).toBe(403)
    expect(await response.text()).toContain('not allowed')

    const blockedProtocol = new Request(
      'https://x.test/gamekee-img?url=http%3A%2F%2Fcdnimg-v2.gamekee.com%2Fa.jpg',
    )
    const protocolResponse = await router.fetch(blockedProtocol, env, createContext())
    expect(protocolResponse.status).toBe(403)
    expect(await protocolResponse.text()).toContain('HTTPS')

    const credentials = new Request(
      'https://x.test/gamekee-img?url=https%3A%2F%2Fuser%3Apass%40cdnimg-v2.gamekee.com%2Fa.jpg',
    )
    const credentialsResponse = await router.fetch(credentials, env, createContext())
    expect(credentialsResponse.status).toBe(403)
    expect(await credentialsResponse.text()).toContain('credentials')

    const nonDefaultPort = new Request(
      'https://x.test/gamekee-img?url=https%3A%2F%2Fcdnimg-v2.gamekee.com%3A8443%2Fa.jpg',
    )
    const portResponse = await router.fetch(nonDefaultPort, env, createContext())
    expect(portResponse.status).toBe(403)
    expect(await portResponse.text()).toContain('default HTTPS port')
  })

  it('带上 www.gamekee.com Referer 代理图片并写入缓存头', async () => {
    const target = 'https://cdnimg-v2.gamekee.com/wiki2.0/a.jpg'
    const fetchMock = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array())
          controller.enqueue(new TextEncoder().encode('image-'))
          controller.enqueue(new TextEncoder().encode('bytes'))
          controller.close()
        },
      })
      return new Response(stream, {
        headers: { 'content-type': 'image/png' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const response = await router.fetch(
      new Request(`https://x.test/gamekee-img?url=${encodeURIComponent(target)}`),
      env,
      createContext(),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toContain('max-age=86400')
    expect(response.headers.get('cache-control')).toContain('stale-if-error=86400')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [fetchedUrl, fetchInit] = fetchMock.mock.calls[0] as unknown as [
      URL,
      RequestInit,
    ]
    expect(fetchedUrl.toString()).toBe(target)
    expect(fetchInit.headers)
      .toBeInstanceOf(Headers)
    expect(new Headers(fetchInit.headers).get('Referer')).toBe(
      'https://www.gamekee.com/',
    )
    expect(fetchInit.redirect).toBe('manual')
    expect(await response.text()).toBe('image-bytes')
  })

  it('非图片响应和上游错误不进入缓存', async () => {
    const nonImage = new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
    const nonImageFetch = vi.fn(async () => nonImage)
    vi.stubGlobal('fetch', nonImageFetch)

    const nonImageResponse = await router.fetch(
      new Request('https://x.test/gamekee-img?url=https%3A%2F%2Fcdnimg-v2.gamekee.com%2Fa.jpg'),
      env,
      createContext(),
    )
    expect(nonImageResponse.status).toBe(502)
    expect(await nonImageResponse.text()).toContain('non-image')
    expect(nonImageFetch).toHaveBeenCalledTimes(1)

    const svgFetch = vi.fn(async () =>
      new Response('<svg onload="alert(1)"></svg>', {
        headers: { 'content-type': 'image/svg+xml' },
      }),
    )
    vi.stubGlobal('fetch', svgFetch)
    const svgResponse = await router.fetch(
      new Request('https://x.test/gamekee-img?url=https%3A%2F%2Fcdnimg-v2.gamekee.com%2Fa.svg'),
      env,
      createContext(),
    )
    expect(svgResponse.status).toBe(502)
    expect(await svgResponse.text()).toContain('unsupported image')
    expect(svgResponse.headers.get('cache-control')).toBe('no-store')
    expect(svgFetch).toHaveBeenCalledTimes(1)

    const errorFetch = vi.fn(async () => new Response('blocked', { status: 567 }))
    vi.stubGlobal('fetch', errorFetch)
    const errorResponse = await router.fetch(
      new Request('https://x.test/gamekee-img?url=https%3A%2F%2Fcdnimg-v2.gamekee.com%2Fa.jpg'),
      env,
      createContext(),
    )
    expect(errorResponse.status).toBe(502)
    expect(await errorResponse.text()).toContain('567')
    expect(errorFetch).toHaveBeenCalledTimes(1)
  })

  it('空图片响应返回 502 且不进入缓存', async () => {
    const emptyFetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close()
        },
      })
      return new Response(stream, {
        headers: { 'content-type': 'image/png' },
      })
    })
    vi.stubGlobal('fetch', emptyFetch)

    const response = await router.fetch(
      new Request('https://x.test/gamekee-img?url=https%3A%2F%2Fcdnimg-v2.gamekee.com%2Fa.jpg'),
      env,
      createContext(),
    )

    expect(response.status).toBe(502)
    expect(await response.text()).toContain('empty body')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(emptyFetch).toHaveBeenCalledTimes(1)
  })

  it('上游网络错误返回 502 且不进入缓存', async () => {
    const networkFetch = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    vi.stubGlobal('fetch', networkFetch)

    const response = await router.fetch(
      new Request('https://x.test/gamekee-img?url=https%3A%2F%2Fcdnimg-v2.gamekee.com%2Fa.jpg'),
      env,
      createContext(),
    )

    expect(response.status).toBe(502)
    expect(await response.text()).toContain('upstream failed')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(networkFetch).toHaveBeenCalledTimes(1)
  })
})
