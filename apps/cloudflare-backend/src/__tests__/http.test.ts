import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchJson } from '@/common/http'

describe('fetchJson', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('2xx 时返回解析后的 JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"code":200,"data":[]}')),
    )

    await expect(fetchJson('https://x.test/api/events')).resolves.toEqual({ code: 200, data: [] })
  })

  it('非 2xx 时抛出带状态码和纯文本 body 的错误（522 场景）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('error code: 522', { status: 522 })),
    )

    await expect(fetchJson('https://x.test/api/events')).rejects.toMatchObject({
      status: 500,
      message: expect.stringContaining('Upstream 522'),
    })
    await expect(fetchJson('https://x.test/api/events')).rejects.toThrow(/error code: 522/)
  })

  it('mock 没有 ok 字段时按成功处理（测试兼容）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ json: async () => ({ code: 200 }) }) as unknown as Response),
    )

    await expect(fetchJson('https://x.test/api/events')).resolves.toEqual({ code: 200 })
  })
})
