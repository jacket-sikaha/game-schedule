---
title: 系统架构与数据链路
tags:
  - engineering
  - architecture
  - data-flow
created: 2026-11-30
updated: 2026-12-16
---

# 系统架构与数据链路

## 仓库边界

当前 monorepo 包含：

- `apps/web-frontend`：React + Vite 静态站点。
- `apps/cloudflare-backend`：Cloudflare Workers API。
- `docs`：工程知识和调研材料。

Vercel cron 代理是独立项目，不在该 monorepo 内。它存在的原因是 Bilibili 的部分上游会屏蔽 Cloudflare 出口 IP。

## JSON API 链路

```text
前端
  → Cloudflare Worker
  → 直接上游 API / Vercel cron 代理
  → 游戏模块解析
  → { code, data: CalendarActivity[] }
```

Worker 的主要约定：

- `GET /pcr`、`/genshin`、`/starrail` 等返回统一活动列表。
- FGO、闪耀！优俊少女依赖 Vercel cron 代理的列表和详情接口。
- 默认导出为未缓存 gateway，可缓存 GET/HEAD 通过 `ctx.exports.ActivityCache` 进入官方 Workers Caching，
  其它请求（含 `/ics/*`、POST、未知路由）走缓存关闭的 `ActivityDirect`。
- `applyWorkerCachePolicy` 按 `common/cache-policy.ts` 写
  `Cache-Control` / `Cloudflare-CDN-Cache-Control`；空 `data`、非 JSON、非 2xx 均 `no-store`。
- CORS 与 `X-Edge-Ingress` 在 gateway 缓存之后添加，不写进共享缓存。
- 缓存响应带 `stale-while-revalidate=300` 和 `stale-if-error=86400`；`/starrail`、`/endfield` 上游请求带 10 秒超时。

详细路由和数据源见 [项目 README](../../../README.md) 与 [iCal 可行性分析](../02-Research/ical-feasibility.md)。

## iCal 链路

### 生成

```text
GitHub Actions
  → 调用 Worker JSON API
  → normalizeIcsActivities
  → buildGameCalendar
  → KV.put("ics:v1:<game>", text)
```

生成器是 Worker 和 GitHub Actions 共用的纯模块：

- `apps/cloudflare-backend/src/ical/generator.mjs`
- `apps/cloudflare-backend/src/ical/generator.d.mts`

### 读取

```text
日历客户端
  → GET /ics/<game>
  → ActivityDirect 旁路（不进 Workers Caching）
  → Worker 读取 ics:v1:<game>
  → text/calendar + ETag + Cache-Control
```

关键设计：

- 单游戏一个 key，不维护总日历。
- 当前 14 个 iCal 游戏，PCR 暂时不进入 iCal。
- KV TTL 为 6 小时，允许错过刷新周期。
- iCal 响应使用 KV 快照，`Cache-Control` 为 `public, max-age=1800, stale-while-revalidate=21600`。KV TTL 为 6 小时，负责冷路径兜底。
- `ETag` 使用生成文本的确定性 hash。

## 错误分层

| 层               | 典型状态    | 排查方向                                 |
| --------------- | ------- | ------------------------------------ |
| 浏览器             | 前端请求失败  | Worker CORS、网络、前端超时                  |
| Worker JSON API | 500     | 上游状态、JSON 解析、游戏模块异常                  |
| Vercel 代理       | 504     | Bilibili 上游超时、Vercel 执行时间            |
| iCal KV 写入      | 400/401 | namespace ID 格式、KV Edit 权限、token 作用域 |
| iCal 生成         | 500/超时  | Worker JSON API、上游响应体、Actions 日志     |

生成脚本会记录非 2xx 响应的 `Content-Type`、`Retry-After` 和截断后的响应体摘要，避免只看到“failed: 500”。

## 相关

- [[00-Home/project-map|项目地图]]
- [[01-Engineering/operations-runbook|运行与排障]]
- [[01-Engineering/vitest-integration-summary|Vitest 接入总结]]
