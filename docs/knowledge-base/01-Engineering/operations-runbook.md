---
title: 运行与排障手册
tags:
  - engineering
  - operations
  - runbook
created: 2026-11-30
updated: 2026-12-08
---

# 运行与排障手册

## 本地检查

```bash
# 后端完整测试
cd apps/cloudflare-backend
pnpm test

# iCal 单测
pnpm exec vitest run src/__tests__/ical.test.ts --coverage.enabled=false

# Worker 打包检查
pnpm build
```

如果本机 Wrangler 的 `xdg.config` 目录不可写，可把 `XDG_CONFIG_HOME` 临时指向项目内的 `.wrangler/config`。

## iCal 刷新

```bash
cd apps/cloudflare-backend
pnpm ics:refresh
```

需要环境变量：

| 名称 | 用途 |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账户 ID |
| `ICS_CLOUDFLARE_API_TOKEN` | 推荐 token；需要 Workers KV Storage Edit |
| `CLOUDFLARE_API_TOKEN` | 旧 token 兜底 |
| `ICS_KV_NAMESPACE_ID` | `ICS_KV` namespace ID |
| `ICS_BACKEND_URL` | Worker 入口地址，可为空使用默认值 |
| `ICS_REFRESH_CONCURRENCY` | 生成并发，当前为 2 |
| `ICS_UPSTREAM_TIMEOUT_MS` | Worker JSON 请求超时，当前为 45000 |
| `ICS_UPSTREAM_RETRIES` | 上游失败重试次数，当前为 2（最多 3 次尝试） |
| `ICS_RETRY_BASE_MS` | 重试退避基数，当前为 3000ms；按 3s、6s 递增 |

不要把这些凭据写入仓库或日志。

## 常见故障

### KV 401

表示 Cloudflare API 认证失败：

- token 是否有效
- 是否有 Workers KV Storage Edit
- token 资源范围是否为账户级，而不是只限某个 Worker
- `ICS_KV_NAMESPACE_ID` 是否与 token 同账户

### KV 400：invalid namespace format

`ICS_KV_NAMESPACE_ID` 必须填 namespace ID，不是 binding 名、Worker 名或带引号的配置片段。

### Worker 返回 500

先看 Actions 错误里的：

- `status`
- `content-type`
- `retry-after`
- `body` 摘要

如果是 `/genshin`，Worker 会尽量把上游状态和响应摘要带入错误；当前上游偶发 500，需要区分临时故障和响应格式变化。

Workflow 的 job 超时为 30 分钟，单游戏最多 3 次尝试，避免重试耗尽 job 时间。

### iCal 报 `Generated calendar contains zero events`

`/fgo`、`/endfield` 等接口返回 200 但 `data` 为空，通常是上游瞬时失败或结构漂移
被解析层吞成空数组，不是 iCal 生成器本身的问题。当前处理：

- Worker 不再缓存空 `data`（L1 / Redis / 24h 兜底副本都不写），并返回
  `Cache-Control: no-store`；
- `generate-ics.mjs` 把零事件视为可重试失败，按 `ICS_RETRY_BASE_MS` 退避重试
  （默认 3s、6s）；
- 重试后仍为零，再检查上游接口与解析结构（如 fz.wiki 的 revision 结构、
  FGO cron 代理的返回）。

零事件不会覆盖 KV 里的旧快照，订阅端仍能读到最后一次成功的日历。

### iCal 504 或超时

优先检查 Worker JSON API，而不是直接延长所有超时。上游详情请求的 N+1 结构可能造成长时间等待。

### iCal 读取旧内容

检查三层时间：

1. KV 写入时间
2. Workers Cache 的 `Cache-Control`
3. 日历客户端自己的刷新间隔

## 发布检查

1. 运行后端测试。
2. 运行 `wrangler deploy --dry-run`。
3. 部署 Worker。
4. 手动运行 `Refresh iCal Snapshots`。
5. 用未缓存的 `/ics/<game>?cachebust=...` 请求验证 KV 读取。
6. 用 ETag 条件请求验证 304。

## 相关

- [[00-Home/project-map|项目地图]]
- [[01-Engineering/system-overview|系统架构与数据链路]]
- [[02-Research/ical-feasibility|iCal 订阅可行性分析]]
