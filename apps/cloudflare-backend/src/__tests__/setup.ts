import { vi } from 'vitest'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'
import customParseFormat from 'dayjs/plugin/customParseFormat'

dayjs.extend(utc)
dayjs.extend(timezone)
dayjs.extend(customParseFormat)
dayjs.tz.setDefault('Asia/Shanghai')

// 全局 mock：避免 Node 环境加载 Cloudflare Workers 专用模块
vi.mock('@/common/redis', () => ({
  getRedisClient: vi.fn(() => null),
  resetRedisClient: vi.fn(),
}))
