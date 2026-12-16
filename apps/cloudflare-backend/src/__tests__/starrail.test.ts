import { afterEach, describe, expect, it, vi } from 'vitest'
import { router } from '@/router'

const env = {
  VITE_STARRAIL_API: 'https://x.test/starrail',
} as any
const ctx = {} as any

const mockFetch = (impl: (...args: any[]) => Promise<Response>) => {
  const fn = vi.fn(impl)
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('/starrail', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('正常请求选择 type_id=4，并给上游请求设置超时 signal', async () => {
    const payload = {
      data: {
        list: [
          { type_id: 1, list: [] },
          { type_id: 4, list: [{ ann_id: 1 }] },
        ],
      },
    }
    const fetchMock = mockFetch(async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )

    const response = await router.fetch(new Request('https://x.test/starrail'), env, ctx)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ type_id: 4, list: [{ ann_id: 1 }] })
    expect((fetchMock.mock.calls[0] as any[])[1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('上游超时/失败时被路由捕获为 500，不影响其它路由', async () => {
    const fetchMock = mockFetch(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })

    const response = await router.fetch(new Request('https://x.test/starrail'), env, ctx)

    expect(response.status).toBe(500)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
