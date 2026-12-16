---
title: Game Events Calendar 项目地图
tags:
  - project-map
  - game-events-calendar
created: 2026-11-30
updated: 2026-12-16
---

# 项目地图

> 这是一个项目驱动入口：先知道系统怎么跑，再按需要进入架构、运行手册或调研笔记。

## 一句话架构

```text
React/Vite 前端
  → Cloudflare Worker（JSON API + Workers Caching）
  → 大部分游戏直接访问上游
  → FGO / 闪耀！优俊少女经过 Vercel cron 代理访问 Bilibili
```

iCal 订阅是另一条读取路径：

```text
GitHub Actions（每 2 小时）
  → 调用 Worker JSON API
  → 生成单游戏 .ics
  → 写入 Cloudflare KV

玩家订阅 /ics/<game>
  → ActivityDirect 旁路，不进入 Workers Caching
  → Worker 读取 KV 快照并返回 ETag
```

## 代码导航

| 区域          | 位置                                                 | 责任                                  |
| ----------- | -------------------------------------------------- | ----------------------------------- |
| 前端          | `apps/web-frontend`                                | 日历页面、活动概览、Banner 预览                 |
| Worker      | `apps/cloudflare-backend`                          | JSON API、Workers Caching、CORS、上游解析  |
| iCal        | `apps/cloudflare-backend/src/ical`                 | ICS 协议生成、KV 响应和 iCal 缓存头            |
| Actions 生成器 | `apps/cloudflare-backend/scripts/generate-ics.mjs` | 批量调用 JSON API 并写 KV                 |
| 定时任务        | `.github/workflows/refresh-ical.yml`               | 每 2 小时刷新单游戏 iCal                    |
| 外部代理        | 独立 Vercel Next.js 项目                               | 规避部分 Bilibili 上游对 Cloudflare IP 的限制 |
| 知识库         | `docs/knowledge-base`                              | 工程实践、数据源调研、运行手册                     |

## 当前能力

- 前端页面覆盖 15 个游戏入口。
- iCal 当前提供 14 个单游戏订阅，PCR 已从 iCal 移除，但 `/pcr` JSON 接口仍保留。
- iCal 不生成总日历；玩家按游戏订阅。
- Worker JSON 请求使用官方 Workers Caching；iCal 请求走 `ActivityDirect` 和 KV 加 ETag 链路。
- 单游戏 iCal 使用 `ics:v1:<game>` KV key。

## 按优先级理解这个项目

### P0：先掌握

1. [[01-Engineering/system-overview|系统架构]]：前端、Worker、代理和 KV 的分工。
2. [[01-Engineering/operations-runbook|运行与排障]]：部署、Actions、Cache/KV/上游错误。
3. Cloudflare Workers 请求生命周期、KV 与 Workers Caching 的区别。
4. iCalendar 的 CRLF、折行、转义、UTC 和稳定 UID。

### P1：开发时常用

1. Workers Caching 只用于 JSON API，不参与 iCal 主读取链路。
2. 各游戏解析器为何需要独立模块，以及如何统一成 `CalendarActivity`。
3. GitHub Actions 的 secrets、并发限制和错误摘要。
4. React 日历组件的层级分配和周视图定位。

### P2：以后再深入

1. 是否把 Vercel 代理迁移到其他出口或自建服务。
2. 是否需要 Workers Caching purge/invalidate 的精细策略。
3. 是否将 iCal 生成从 Actions 迁移到 Cloudflare Paid Cron。

## 当前观察项

- 原神上游偶发 500：生成脚本现在会记录响应体摘要，先看 `content-type` 和 `body` 判断是上游错误还是解析错误。
- 星穹铁道和终末地在 Worker 中有 10 秒上游超时；Actions 使用 45 秒超时和 2 次重试。
- `ICS_KV` 使用独立 KV namespace；iCal REST 写入需要 KV Edit 权限。
- `pcr` 暂时不进入 iCal，但保留原有 JSON 页面。

## 相关入口

- [[00-Home/Home|知识库首页]]
- [[01-Engineering/Engineering|工程实践]]
- [[02-Research/Research|调研结论]]
- [[02-Research/ical-feasibility|iCal 订阅可行性分析]]
