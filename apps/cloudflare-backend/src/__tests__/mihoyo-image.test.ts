import { afterEach, describe, expect, it, vi } from 'vitest'
import { router } from '@/router'

const env = {} as Env
const createContext = () => ({}) as unknown as ExecutionContext

describe('GET /mihoyo-img', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('仅允许 miHoYo 静态图片域名，拒绝任意 URL 代理', async () => {
    const blockedHost = new Request(
      'https://x.test/mihoyo-img?url=https%3A%2F%2Fexample.com%2Fa.jpg',
    )
    const response = await router.fetch(blockedHost, env, createContext())
    expect(response.status).toBe(403)
    expect(await response.text()).toContain('not allowed')

    const blockedSubdomain = new Request(
      'https://x.test/mihoyo-img?url=https%3A%2F%2Fevil.sdk-webstatic.mihoyo.com%2Fa.jpg',
    )
    const subdomainResponse = await router.fetch(blockedSubdomain, env, createContext())
    expect(subdomainResponse.status).toBe(403)

    const blockedProtocol = new Request(
      'https://x.test/mihoyo-img?url=http%3A%2F%2Fsdk-webstatic.mihoyo.com%2Fa.jpg',
    )
    const protocolResponse = await router.fetch(blockedProtocol, env, createContext())
    expect(protocolResponse.status).toBe(403)
    expect(await protocolResponse.text()).toContain('HTTPS')

    const credentials = new Request(
      'https://x.test/mihoyo-img?url=https%3A%2F%2Fuser%3Apass%40sdk-webstatic.mihoyo.com%2Fa.jpg',
    )
    const credentialsResponse = await router.fetch(credentials, env, createContext())
    expect(credentialsResponse.status).toBe(403)
    expect(await credentialsResponse.text()).toContain('credentials')

    const nonDefaultPort = new Request(
      'https://x.test/mihoyo-img?url=https%3A%2F%2Fsdk-webstatic.mihoyo.com%3A8443%2Fa.jpg',
    )
    const portResponse = await router.fetch(nonDefaultPort, env, createContext())
    expect(portResponse.status).toBe(403)
    expect(await portResponse.text()).toContain('default HTTPS port')
  })

  it('缺少 url 参数时返回 400', async () => {
    const response = await router.fetch(
      new Request('https://x.test/mihoyo-img'),
      env,
      createContext(),
    )
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('invalid')
  })

  it('优先通过 wsrv.nl 代理 miHoYo 图片并写入缓存头', async () => {
    const target =
      'https://sdk-webstatic.mihoyo.com/upload/ann/2026/12/25/banner_transformed.jpg' +
      '?x-oss-process=image%2Fresize%2Cw_480%2Fformat%2Cwebp'
    const fetchMock = vi.fn(async () =>
      new Response('webp-bytes', { headers: { 'content-type': 'image/webp' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const response = await router.fetch(
      new Request(`https://x.test/mihoyo-img?url=${encodeURIComponent(target)}`),
      env,
      createContext(),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toContain('max-age=86400')
    expect(response.headers.get('cache-control')).toContain('stale-if-error=86400')
    expect(response.headers.get('cloudflare-cdn-cache-control')).toContain('max-age=86400')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [fetchedUrl, fetchInit] = fetchMock.mock.calls[0] as unknown as [
      URL,
      RequestInit,
    ]
    const parsedFetchedUrl = new URL(fetchedUrl.toString())
    expect(parsedFetchedUrl.origin).toBe('https://wsrv.nl')
    expect(parsedFetchedUrl.pathname).toBe('/')
    expect(parsedFetchedUrl.searchParams.get('url')).toBe(target)
    const headers = new Headers(fetchInit.headers)
    expect(headers.get('Accept')).toContain('image/webp')
    expect(headers.get('Accept-Encoding')).toBe('identity')
    expect(headers.get('Referer')).toBeNull()
    expect(fetchInit.redirect).toBe('manual')
    expect(await response.text()).toBe('webp-bytes')
  })

  it('wsrv.nl 返回 5xx 时回退直连，并继续写入图片缓存头', async () => {
    const target =
      'https://sdk-webstatic.mihoyo.com/upload/ann/2026/12/25/banner_transformed.jpg' +
      '?x-oss-process=image%2Fresize%2Cw_480%2Fformat%2Cwebp'
    let fallbackBodyCancelled = false
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('upstream error'))
            },
            cancel() {
              fallbackBodyCancelled = true
            },
          }),
          { status: 503 },
        ),
      )
      .mockResolvedValueOnce(
        new Response('direct-webp', {
          headers: { 'content-type': 'image/webp' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const response = await router.fetch(
      new Request(`https://x.test/mihoyo-img?url=${encodeURIComponent(target)}`),
      env,
      createContext(),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect(response.headers.get('cache-control')).toContain('max-age=86400')
    expect(await response.text()).toBe('direct-webp')
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const [directUrl, directInit] = fetchMock.mock.calls[1] as unknown as [
      URL,
      RequestInit,
    ]
    expect(directUrl.toString()).toBe(target)
    expect(directInit.redirect).toBe('manual')
    expect(new Headers(directInit.headers).get('Referer')).toBeNull()
    expect(fallbackBodyCancelled).toBe(true)
  })

  it('wsrv.nl 超时或网络错误时回退直连', async () => {
    const target =
      'https://sdk-webstatic.mihoyo.com/upload/ann/2026/12/25/banner.jpg'
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      )
      .mockResolvedValueOnce(
        new Response('direct-image', {
          headers: { 'content-type': 'image/jpeg' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const response = await router.fetch(
      new Request(`https://x.test/mihoyo-img?url=${encodeURIComponent(target)}`),
      env,
      createContext(),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    expect(await response.text()).toBe('direct-image')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('直连结果为空时返回 502 且不进入缓存', async () => {
    const target =
      'https://sdk-webstatic.mihoyo.com/upload/ann/2026/12/25/banner.jpg'
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('upstream error', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close()
            },
          }),
          { headers: { 'content-type': 'image/jpeg' } },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    const response = await router.fetch(
      new Request(`https://x.test/mihoyo-img?url=${encodeURIComponent(target)}`),
      env,
      createContext(),
    )

    expect(response.status).toBe(502)
    expect(await response.text()).toContain('empty body')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('wsrv.nl 超时且直连失败时返回 502 且不进入缓存', async () => {
    const target =
      'https://sdk-webstatic.mihoyo.com/upload/ann/2026/12/25/banner.jpg'
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      )
      .mockRejectedValueOnce(new TypeError('fetch failed'))
    vi.stubGlobal('fetch', fetchMock)

    const response = await router.fetch(
      new Request(`https://x.test/mihoyo-img?url=${encodeURIComponent(target)}`),
      env,
      createContext(),
    )

    expect(response.status).toBe(502)
    expect(await response.text()).toContain('upstream failed')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('非图片响应和上游错误不进入缓存', async () => {
    const nonImageFetch = vi.fn(async () =>
        new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
      )
    vi.stubGlobal('fetch', nonImageFetch)

    const nonImageResponse = await router.fetch(
      new Request(
        'https://x.test/mihoyo-img?url=https%3A%2F%2Fsdk-webstatic.mihoyo.com%2Fa.jpg',
      ),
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
      new Request('https://x.test/mihoyo-img?url=https%3A%2F%2Fsdk-webstatic.mihoyo.com%2Fa.svg'),
      env,
      createContext(),
    )
    expect(svgResponse.status).toBe(502)
    expect(await svgResponse.text()).toContain('unsupported image')
    expect(svgFetch).toHaveBeenCalledTimes(1)

    const errorFetch = vi.fn(async () => new Response('blocked', { status: 403 }))
    vi.stubGlobal('fetch', errorFetch)
    const errorResponse = await router.fetch(
      new Request(
        'https://x.test/mihoyo-img?url=https%3A%2F%2Fsdk-webstatic.mihoyo.com%2Fa.jpg',
      ),
      env,
      createContext(),
    )
    expect(errorResponse.status).toBe(502)
    expect(await errorResponse.text()).toContain('403')
    expect(errorFetch).toHaveBeenCalledTimes(2)
  })
})
