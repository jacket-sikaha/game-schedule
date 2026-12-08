---
title: 缓存策略（Workers Cache + Redis L2）
tags:
  - engineering
  - caching
  - performance
---

# 缓存策略

JSON API 的缓存从「全站 Redis 中间件」改成「按路由分层的两级缓存」。策略表在
`apps/cloudflare-backend/src/common/cache-policy.ts`，改策略只改这一个文件。

## 为什么改

2026-12 的实测（Cloudflare Worker 在 AMS/PHX，Redis 在 ap-east-1 香港）：

| 指标 | 数值 |
|---|---:|
| 新建 Redis 连接 + TLS + AUTH + 首次 GET | **1.7–1.9s** |
| 复用连接后的单条命令 | ~0.19s |
| `GET /zzz-404`（只做一次 Redis GET，不做任何业务） | **1.72–1.80s** |
| `GET /zzz` 缓存命中 | 1.69–2.71s |
| `/zzz` 上游直连 | 0.17–0.23s |
| `/endfield` 上游直连 | ~0.35s |

结论：旧实现每个请求 `new Redis()` + `disconnect()`，等于把 1.9s 的握手成本
摊到每个请求上；对上游只要 0.2–0.4s 的接口，缓存反而是负收益。

## 分层

```
请求 → Workers Cache（per-colo，命中时 handler 完全不执行）
         └ 未命中 → Redis（仅策略表标记的重接口）
                     └ 未命中 → 上游 + 解析
```

响应头 `Cache-Status` 取值：`HIT`（边缘）、`HIT-REDIS`（Redis）、`MISS`、`BYPASS`。

## 策略表

| 路由 | 边缘 TTL | Redis TTL | 依据 |
|---|---:|---:|---|
| `zzz` `endfield` `genshin` `starrail` `ba` `ba-jp` `nikke` `cbjq` `nte` `pcr` | 300s | — | 单次上游，冷路径 ≤ ~2s |
| `fgo` `umamusume` | 60s | 900s | cron 聚合，冷 5–11s |
| `ak` | 60s | 900s | 列表 + 每条详情（N+1） |
| `mc` `pns` | 60s | 900s | 库街区多次请求 |
| `ics/*` | — | — | 由 ical 模块自己管（KV + ETag） |

规则：**冷路径 < 1s 只走边缘缓存；> 1s 才加 Redis**。L1 TTL 必须短于 L2，
否则两层同时过期，Redis 等于没用。

## 实现要点

- Redis 客户端改为 isolate 级单例（`src/common/redis.ts`），不再每请求建连/断开。
- `connectTimeout: 1500`、`commandTimeout: 800`、外层 race 700ms，
  `enableOfflineQueue: false`：连不上立即失败并走上游。
- 连接重试 5 次后进入 30s 冷却，避免每个请求都触发一轮重连。
- 必须给 ioredis 挂 `error` 监听，否则未处理的 `error` 事件会变成 500。
- 缓存写入全部走 `ctx.waitUntil`，不阻塞响应。
- 边缘缓存 key 只用 `origin + pathname`，忽略 query，避免 `?cb=` 产生无限条目。
- 只缓存 2xx 的 JSON，避免把 500/522 缓存 5 分钟。
- 空 `data` 数组不写任何一层（L1 / Redis / 24h 兜底副本），并显式返回
  `Cache-Control: no-store`：上游瞬断常被解析层吞成 `200 + []`，一旦缓存，
  iCal 刷新和前端轮询会在 5–15 分钟内持续拿到空结果。

## 实测效果（本地 `wrangler dev`）

| 请求 | 改前 | 改后 |
|---|---:|---:|
| `/zzz` 冷 | ~4.2s（2s GET 超时 + 2s SET 超时） | 0.25s |
| `/zzz` 热 | — | **0.012s** |
| `/genshin` 热 | ~1.8s | 0.012s |
| `/fgo` 冷（本地 Redis 不可达） | ~6.8s | 2.8s（Redis 立即失败 + cron） |

## 相关

- [[01-Engineering/system-overview|系统架构与数据链路]]
- [[01-Engineering/operations-runbook|运行与排障手册]]
