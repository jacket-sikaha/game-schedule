import { describe, expect, it } from 'vitest'
import { runBatch } from '@/common/batch'

describe('runBatch', () => {
  it('全部成功时按原顺序返回结果', async () => {
    const { values, failures } = await runBatch({
      items: [1, 2, 3],
      concurrency: 2,
      mapper: async (n) => n * 2,
    })

    expect(values).toEqual([2, 4, 6])
    expect(failures).toHaveLength(0)
  })

  it('部分失败时保留成功结果，并记录失败项', async () => {
    const { values, failures } = await runBatch({
      items: [1, 2, 3],
      concurrency: 2,
      mapper: async (n) => {
        if (n === 2) throw new Error('boom')
        return n
      },
    })

    expect(values).toEqual([1, 3])
    expect(failures.map((failure) => failure.item)).toEqual([2])
  })

  it('全部失败时抛出第一个错误（保留原始 status）', async () => {
    const error = Object.assign(new Error('upstream 504'), { status: 504 })

    await expect(
      runBatch({
        items: [1, 2],
        concurrency: 2,
        mapper: async () => {
          throw error
        },
      }),
    ).rejects.toMatchObject({ status: 504 })
  })

  it('配置 retryDelayMs 时失败项会重试一次', async () => {
    let calls = 0
    const { values, failures } = await runBatch({
      items: [1],
      concurrency: 1,
      retryDelayMs: 1,
      mapper: async (n) => {
        calls += 1
        if (calls === 1) throw new Error('transient')
        return n
      },
    })

    expect(calls).toBe(2)
    expect(values).toEqual([1])
    expect(failures).toHaveLength(0)
  })

  it('并发数不超过配置上限', async () => {
    let inFlight = 0
    let peak = 0

    await runBatch({
      items: [1, 2, 3, 4, 5, 6],
      concurrency: 2,
      mapper: async (n) => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight -= 1
        return n
      },
    })

    expect(peak).toBeLessThanOrEqual(2)
  })
})
