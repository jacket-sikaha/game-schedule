---
title: 远程 MCP 服务
tags:
  - engineering
  - mcp
  - cloudflare
created: 2026-12-19
updated: 2026-12-19
---

# 远程 MCP 服务

## 目标与边界

现有 Cloudflare Worker 提供无状态 Streamable HTTP MCP。入口是 `POST /mcp`，公网地址为 `https://gebc.lee-sikaha.cloudns.ch/mcp`。服务已部署，生产校验见下文。

服务采用方案 A。它不引入 Durable Objects，不使用 stdio，也不增加独立服务。每次请求都会创建 MCP server 和 transport。

服务只读，只返回真实活动或公告数据。它不提供 iCal 工具，也不暴露 `pcr`。原有 `/pcr` JSON API 不受影响。

`POST /mcp` 通过 gateway 的 `ActivityDirect` 分支进入 router，不经过 Workers Caching。所有 MCP 响应都显式设置 `Cache-Control: no-store`。

工具复用各游戏现有的 `loadGamePayload()`。该函数与 `/ics/*` 使用同一套抓取和解析逻辑，因此项目不需要维护第二套数据源逻辑。

## 入口与限流

路由位于 `apps/cloudflare-backend/src/router.ts`。`.all('/mcp', ...)` 调用 `handleMcpRequest()`。

限流绑定位于 `apps/cloudflare-backend/wrangler.toml` 的 `[[ratelimits]]`。绑定名是 `MCP_RATE_LIMITER`，`namespace_id = "2001"`，`limit = 60`，`period = 60`，即每 60 秒允许 60 次请求。

限流 key 为 `mcp:${CF-Connecting-IP}`。请求缺少该请求头时，key 使用 `mcp:unknown`。

超限时服务返回 HTTP 429。响应头包括 `Content-Type: application/json`、`Cache-Control: no-store` 和 `Retry-After: 60`。响应体是以下 JSON-RPC 错误：

```json
{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"Too many requests, slow down"}}
```

Cloudflare Rate Limiting API 提供近似限流，按机房统计。它适合限制入口请求量，不适合作为精确配额或计费依据。生产实测结果见下文 `生产校验`。

本地 `wrangler dev` 测试使用同一 `CF-Connecting-IP` 连续发送 80 次 `tools/list`。前 60 次返回 200，后 20 次返回 429，没有返回 500。首个 429 响应带 `Retry-After: 60` 和 `Cache-Control: no-store`，JSON-RPC 错误体与上文一致。开发服务器可以模拟限流计数。生产环境按机房统计的近似行为仍需部署后实测。

服务提前返回 429 或 500 时，会先最多排空 64 KiB 请求体，再发送响应。`handler.ts` 中的 `discardRequestBody` 负责这一步。请求体超过 64 KiB 时，该函数取消请求流。缺少这一步时，本地 dev 中的 workerd 会在响应发出后继续读取请求流，抛出 `Can't read from request stream after response has been sent`，并导致部分请求返回 500 或连接断开。首轮 80 次实测结果为 `200=60, 429=14, 500=6`。加入排空逻辑后，复测结果为 `200=60, 429=20, 500=0`。64 KiB 上限可以避免被拒绝的超大请求体拖住处理流程。生产环境是否仍需要这一步排空，尚未单独验证。

## 工具

### `list_games`

`list_games` 返回 `{ timezone: "Asia/Shanghai", games: [{ key, name, timezone }] }`。当前包含 14 个游戏：`genshin`、`starrail`、`zzz`、`fgo`、`ak`、`mc`、`pns`、`ba`、`ba-jp`、`nikke`、`cbjq`、`endfield`、`nte`、`umamusume`。列表不含 `pcr`。

### `get_events`

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `game` | 是 | 游戏 key 或 `list_games` 返回的中文名。匹配不区分大小写，并忽略首尾空格。 |
| `from` | 否 | 只保留在此时间之后仍未结束的活动。支持 `YYYY-MM-DD` 和 `YYYY-MM-DD HH:mm`，两者按北京时间解释。也支持带时区的 ISO 8601。 |
| `to` | 否 | 只保留在此时间之前已开始的活动。只写日期时，时间取当天 23:59:59.999，按北京时间计算。 |
| `status` | 否 | `ongoing`、`upcoming` 或 `ended`。 |
| `include_content` | 否 | 默认 `false`。设为 `true` 时返回正文纯文本。单条正文超过 800 字符时截断，并添加 `content_truncated: true`。 |

- 状态判定按以下规则执行。开始时间解析失败时，状态为 `unknown`。`end_time <= now` 时，状态为 `ended`。`start_time > now` 时，状态为 `upcoming`。其余状态为 `ongoing`。没有结束时间的活动按开始时间判定为 `ongoing` 或 `upcoming`。
- `from` 和 `to` 使用区间重叠语义。例如，2023 年开始、2035 年结束的活动会出现在 2026-12 的查询结果中。带时间过滤时，无法解析开始时间的活动会被排除。
- 结果按开始时间升序排序。无法解析开始时间的活动排在最后。`total` 表示过滤前的有效活动数，`count` 表示过滤后的数量。
- 活动 `id` 优先取上游 `id`、`ann_id` 或 `activityId`。这些字段都缺失时，服务使用与 iCal 相同的 FNV-1a 规则生成稳定 `id`。`banner` 和 `linkUrl` 如果以 `//` 开头，服务会补上 `https:`。
- `include_content` 只能返回上游 loader 保留在 payload 中的正文。当前 `nte` 实测可以返回正文。`genshin` 和 `ak` 的共享 loader 不保留正文，以控制 `/genshin`、`/ak` 响应体和 iCal 体积。因此这两个游戏传入 `include_content: true` 时也不会返回 `content`。
- 上游失败、未知游戏、非法日期或 `from > to` 时，服务返回 MCP tool result 的文本错误，并设置 `isError: true`。错误不会抛到 HTTP 层。

## 代码位置

| 文件 | 作用 |
| --- | --- |
| `apps/cloudflare-backend/src/mcp/games.ts` | 定义游戏清单和中文名别名解析，并排除 `pcr`。 |
| `apps/cloudflare-backend/src/mcp/events.ts` | 解析时间，执行状态过滤和区间过滤，排序，清洗正文并截断 800 字符。 |
| `apps/cloudflare-backend/src/mcp/server.ts` | 注册 `list_games` 和 `get_events`，设置只读 annotations。 |
| `apps/cloudflare-backend/src/mcp/handler.ts` | 处理入口限流，创建无状态 MCP handler，强制 `no-store`，并处理错误。 |
| `apps/cloudflare-backend/src/ical/index.ts` | 导出 `loadGamePayload(gameKey, env, options)`，供 MCP 复用。 |
| `apps/cloudflare-backend/src/ical/generator.mjs` | 导出 `GAME_LABELS` 和 `extractActivityRows`。 |
| `apps/cloudflare-backend/src/__tests__/mcp.test.ts` | 包含 19 个 MCP 单测。 |

## 本地校验

在 `apps/cloudflare-backend` 下执行：

```bash
pnpm type-check
pnpm exec vitest run src/__tests__/mcp.test.ts --coverage.enabled=false --reporter=verbose
pnpm test
pnpm build
```

2026-12-19 实测结果：

- `pnpm type-check` 通过，退出码为 0。
- MCP 单测 19/19 通过。
- 后端全量测试覆盖 19 个测试文件、248 个用例，全部通过。全量覆盖率为 statements 93.04%、branches 83.04%、functions 96.49%、lines 94.48%。`src/mcp` 覆盖率为 statements 96.66%、branches 92.71%、functions 100%、lines 98.87%。
- `pnpm build` 执行 `wrangler deploy --dry-run` 并通过。Total Upload 为 2081.27 KiB，gzip 后为 415.28 KiB。绑定列表包含 `env.MCP_RATE_LIMITER (60 requests/60s)`。
- `wrangler dev` 本地探测中，`initialize`、`tools/list` 和 `list_games` 都返回 200，且带 `Cache-Control: no-store`。`get_events` 实测 `starrail` 返回 16 条，`genshin` 返回 13 条，`ak` 返回 6 条，`nte` 返回 3 条。`GET /mcp` 返回 405 和 `Allow: POST`。未知游戏 `pcr` 与非法日期 `2025-02-30` 返回 tool `isError: true`。原有 `GET /genshin` 仍返回 200。
- 本地 dev 限流压测使用同一 IP 连续发送 80 次 `tools/list`，结果为 `200=60, 429=20, 500=0`。dev 日志没有 request-stream 报错。
- 本地 dev 下 `GET /genshin` 返回 `public, max-age=0`。本地没有复现生产 Workers Caching 的完整缓存头，即 `Cloudflare-CDN-Cache-Control` 的 `max-age=300, stale-while-revalidate=300, stale-if-error=86400`。该缓存策略无法在本地验证，生产观察见下文。

## 生产校验

2026-12-19 对已部署 Worker `gebackend` 执行只读探测。Cloudflare API 返回的当前 deployment 为 `fd42c80b-49a2-4b7e-bd33-4330b4c54ca9`，version 为 `7252593b-4286-48e6-9f26-663f95cb11f2`，创建时间为 `2026-12-19T08:03:21.817553Z`。该版本 settings 确认存在 `MCP_RATE_LIMITER` 绑定，参数为 `namespace_id = "2001"`、`simple.limit = 60`、`simple.period = 60`。部署脚本包含 ``env.MCP_RATE_LIMITER.limit({ key: `mcp:${ip}` })`` 路径。

- 协议帧探测中，`POST /mcp` 的 `initialize` 返回 HTTP 200、`Content-Type: text/event-stream`、`Cache-Control: no-store`、`protocolVersion: 2025-06-18` 和 `serverInfo: game-events-calendar 0.1.0`。`GET /mcp` 返回 HTTP 405、`Allow: POST` 和 `Cache-Control: no-store`。响应经过 `X-Edge-Ingress: AMS`。
- 真实 MCP 客户端端到端测试使用 `@modelcontextprotocol/sdk` 1.32.3 的 `Client` 和 `StreamableHTTPClientTransport`，连接公网 `/mcp`。握手成功。`tools/list` 返回 2 个工具，即 `list_games` 和 `get_events`，两者都有 `readOnlyHint: true` 和 `destructiveHint: false`。`list_games` 返回 14 个游戏。`get_events` 实测 `starrail` 返回 16 条，`genshin + status=ongoing` 返回 13 条，`nte + include_content=true` 返回 3 条且包含正文。`pcr` 与 `from=2025-02-30` 都以 tool `isError: true` 返回文本错误。真实客户端单次调用耗时约 0.7 至 3.9 秒，耗时受上游抓取影响。
- Codex 真实接入测试先执行 `codex mcp add game-events-calendar --url https://gebc.lee-sikaha.cloudns.ch/mcp`。`codex mcp get game-events-calendar` 确认类型为 `streamable_http`。测试使用 `codex exec --json --sandbox read-only`，在 Codex 会话内调用 `mcp__game_events_calendar__list_games` 和 `mcp__game_events_calendar__get_events`。`list_games` 返回 14 个游戏和 `Asia/Shanghai`。`starrail` 返回 16/16 条，`genshin + status=ongoing` 返回 13/13 条，`nte + include_content=true` 返回 3/3 条且都包含 `content`。`pcr` 与 `from=2025-02-30` 都以工具错误文本返回，Codex 事件状态为 `failed`。Codex 启动时会探测 `resources/list` 和 `resources/templates/list`，两者都返回 `-32601 Method not found`。服务只暴露 tools，因此该探测不影响工具调用。
- 生产限流探测使用同一客户端公网 IP 向 `POST /mcp` 的 `tools/list` 发送压测请求。`CF-Connecting-IP` 探测值为 `183.27.177.222`。测试包括 70 次顺序请求、80 次并发请求（耗时 4.578 秒）、20 次并发请求、26.6 秒内 80 次请求和 66.3 秒内 120 次请求。所有测试都没有观察到 HTTP 429。最后一轮结果为 `200=115`，另有 5 次客户端 `fetch failed`。只有 20 次并发那轮和少量 curl 探测逐条记录了 `CF-RAY`，值为 `AMS`。其他压测脚本只记录状态和错误，没有逐条记录 `CF-RAY`。另一次 `cdn-cgi/trace` 显示客户端出口经过 `LAX` 和 `SJC`。入口机房与限流计数位置的关系尚未确定。生产 429 尚未触发，限流效果未验证。Cloudflare 官方文档说明 Rate Limiting API 使用近似限流，按机房统计，且计数最终一致。本部署的 placement 为单区域 `aws:ap-east-1`。`handler.ts` 中的 `if (limiter)` 在绑定缺失时会静默跳过限流。因此，仅靠继续发送 HTTP 请求无法区分计数分散或近似与绑定在运行时未生效这两种情况。确认原因需要 Worker 日志或 analytics。
- 现有 JSON API 缓存观察结果如下。`GET /genshin` 返回 200、`Cache-Control: public, max-age=0` 和 `CF-Cache-Status: HIT`，Age 为 297。`GET /genshin?cb=prod-check-20261219` 返回 200 和 `CF-Cache-Status: UPDATING`，Age 为 300。`GET /endfield` 与带 `cb` 的请求都返回 200 和 `HIT`，Age 分别为 705 和 706。`GET /starrail` 与带 `cb` 的请求都返回 200 和 `UPDATING`，Age 分别为 306 和 308。较早一次 `/starrail` 探测曾返回 500、`Cache-Control: no-store` 和 `BYPASS`，复测恢复为 200。客户端看不到 `Cloudflare-CDN-Cache-Control`。因此，这里只能通过 `CF-Cache-Status` 和 `Age` 间接确认缓存命中，以及约 300 秒时的 stale 重验证状态。这些结果不能证明客户端直接读到了生产 stale-while-revalidate 响应头。

## 后续待办

- 生产限流尚未触发 429。需要继续排查 `MCP_RATE_LIMITER` 在 `ActivityDirect` 路径的生效情况。`handler.ts` 的 `if (limiter)` 在绑定缺失时会静默放行。不能只依赖更长窗口的 HTTP 压测。下一步应补充 Worker 日志或 analytics，或者让缺失绑定显式报错，再确认限流是否生效。当前不能认为限流已生效。
- 生产环境已用真实 MCP 客户端完成端到端握手和工具调用，也完成了 Codex CLI 接入实测。后续可以补测更多 MCP 客户端和宿主。
- Codex 启动时会探测 `resources/list` 和 `resources/templates/list`，并收到 `-32601`。当前不影响 tools。如果不想看到该探测错误，可以评估补充 resources 能力，或在客户端侧忽略。
- 如果需要更多游戏支持 `include_content`，再评估让对应 loader 可选保留正文，同时避免增大现有 JSON API 和 iCal 负载。
