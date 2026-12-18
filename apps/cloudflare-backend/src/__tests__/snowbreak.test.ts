import { afterEach, describe, it, expect, vi } from 'vitest'
import dayjs from 'dayjs'
import { getSnowBreakEventData, matchTime } from '../snowbreak/util'

const LIST_URL = 'https://www.cbjq.com/api.php?op=search_api&action=get_article_list&catid=7131'
const PUBLISH_TIME = String(Math.floor(new Date('2025-05-22T00:00:00Z').getTime() / 1000))
const CONTENT = '活动时间：05月23日 10:00 - 06月06日 10:00'

const makeList = (count: number) => ({
  data: {
    list: Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      catid: '7131',
      title: `活动 ${index + 1}`,
      url: `/article/${index + 1}`,
      thumb: `thumb-${index + 1}`,
      inputtime: PUBLISH_TIME,
    })),
    total: count,
  },
})

const makeDetail = (id: number, content = CONTENT) => ({
  data: [
    {
      id,
      title: `活动 ${id}`,
      content,
      url: `https://www.cbjq.com/article/${id}`,
      inputtime: PUBLISH_TIME,
      description: '',
    },
  ],
})

const okJson = (payload: unknown) =>
  ({ ok: true, status: 200, json: async () => payload }) as Response

describe('snowbreak/util', () => {
  describe('matchTime', () => {
    it('基本日期范围提取', () => {
      const result = matchTime('活动时间：05月23日 维护后 - 06月06日 10:00', new Date('2025-05-22').getTime())
      expect(result).toBeDefined()
      expect(result!).toHaveLength(1)
      expect(result![0].start_time).toBeDefined()
      expect(result![0].end_time).toBeDefined()
    })

    it('起始时间没有小时时自动补 04:00', () => {
      const result = matchTime('活动时间：05月23日 - 06月06日 10:00', new Date('2025-05-22').getTime())
      expect(result![0].start_time).toContain('04:00')
    })

    it('结束时间无小时时不匹配', () => {
      const result = matchTime('活动时间：05月23日 10:00 - 06月06日', new Date('2025-05-22').getTime())
      expect(result).toBeUndefined()
    })

    it('跨年：12月→1月', () => {
      const result = matchTime('活动时间：12月23日 10:00 - 01月06日 10:00', new Date('2025-12-22').getTime())
      const start = dayjs(result![0].start_time)
      const end = dayjs(result![0].end_time)
      expect(end.year()).toBe(start.year() + 1)
    })

    it('同年', () => {
      const result = matchTime('活动时间：06月01日 10:00 - 06月15日 10:00', new Date('2025-05-30').getTime())
      expect(dayjs(result![0].start_time).year()).toBe(2025)
      expect(dayjs(result![0].end_time).year()).toBe(2025)
    })

    it('发布时间距活动2个月以上→加1年', () => {
      const result = matchTime('活动时间：01月15日 10:00 - 01月20日 10:00', new Date('2025-12-01').getTime())
      expect(dayjs(result![0].start_time).year()).toBe(2026)
    })

    it('无匹配返回 undefined', () => {
      expect(matchTime('没有活动时间', new Date().getTime())).toBeUndefined()
    })

    it('只有一个日期不匹配', () => {
      expect(matchTime('活动时间：05月23日 10:00', new Date('2025-05-22').getTime())).toBeUndefined()
    })

    it('Snowbreak 真实格式（单数字月日）', () => {
      const result = matchTime('活动时间：5月23日 10:00 - 6月6日 10:00', new Date('2025-05-22').getTime())
      expect(result![0].start_time).toBe('2025-05-23 10:00')
      expect(result![0].end_time).toBe('2025-06-06 10:00')
    })
  })

  describe('getSnowBreakEventData', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('列表和详情请求带超时 signal，并返回原有字段', async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input)
        if (url.includes('action=get_article_list')) return okJson(makeList(2))
        const id = Number(new URL(url).searchParams.get('id'))
        return okJson(makeDetail(id))
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await getSnowBreakEventData(LIST_URL)

      expect(result).toHaveLength(2)
      expect(result[0]).toMatchObject({
        id: 1,
        title: '活动 1',
        start_time: '2025-05-23 10:00',
        end_time: '2025-06-06 10:00',
        linkUrl: 'https://www.cbjq.com/article/1',
        banner: 'thumb-1',
      })
      expect(fetchMock).toHaveBeenCalledTimes(3)
      for (const call of fetchMock.mock.calls) {
        expect(call[1]?.signal).toBeInstanceOf(AbortSignal)
      }
    })

    it('详情并发不超过 4', async () => {
      let active = 0
      let maxActive = 0
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('action=get_article_list')) return okJson(makeList(8))
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 10))
        active -= 1
        const id = Number(new URL(url).searchParams.get('id'))
        return okJson(makeDetail(id))
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await getSnowBreakEventData(LIST_URL)

      expect(result).toHaveLength(8)
      expect(maxActive).toBe(4)
    })

    it('单条详情失败时跳过该条，其余活动继续返回', async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('action=get_article_list')) return okJson(makeList(3))
        const id = Number(new URL(url).searchParams.get('id'))
        if (id === 2) throw new Error('detail timeout')
        return okJson(makeDetail(id))
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await getSnowBreakEventData(LIST_URL)

      expect(result.map((item) => item.id)).toEqual([1, 3])
    })

    it('全部详情失败时抛出错误', async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('action=get_article_list')) return okJson(makeList(2))
        return {
          ok: false,
          status: 502,
          text: async () => 'bad gateway',
          json: async () => ({}),
        } as Response
      })
      vi.stubGlobal('fetch', fetchMock)

      await expect(getSnowBreakEventData(LIST_URL)).rejects.toThrow(/Upstream 502/)
    })
  })
})
