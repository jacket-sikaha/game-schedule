---
title: 去掉 Redis 的决策记录
tags:
  - engineering
  - caching
  - decision
---

# 去掉 Redis 的决策记录

本文记录 2026 年 12 月删除 Redis 的决定。当前缓存实现已经迁移到 Workers Caching，详见 [[01-Engineering/caching-strategy|缓存策略]]。

结论是删除 Redis，并且不再恢复。

问题不是"Redis 慢一点"，而是它在当前部署形态下从未命中，且被调用时是净损失。

## 依据

### 1. 它实际没有工作

- 94 小时、2674 次请求的观测里 `HIT-REDIS` 为 **0 次**。
- 日志持续出现 `Redis get skipped: Stream isn't writeable ...` 与
  `Cannot perform I/O on behalf of a different request`（3 天 4 次）。
- 后者是 Workers 的硬限制：**socket 绑定在创建它的请求上，不能跨请求复用**。
  改成 isolate 级单例后，连接在下一个请求里就不可用了。

### 2. 即使 socket 限制不存在，收益也不成立

把"最优情况"算干净：握手成本为 0，每条命令只付 190ms（跨洲 RTT），L2 命中还回填 L1。

| 口径 | 结果 |
|---|---|
| 94h 内 Redis 命中次数 | 254 次（2.7 次/小时） |
| 相对"现策略"（edge 60s）省下的等待 | 322s / 94h ≈ **3.4 秒/小时** |
| 相对"最好的无 Redis 方案"（edge 900s） | 163s / 94h ≈ **1.7 秒/小时** |
| 收益集中度 | 322s 里 89% 来自 `/ak` 一条路由 |

关键对比：`edge=900s（无 Redis）` 与 `edge=60s + Redis=900s` 的陈旧上界相同，
但前者命中只要约 11ms，后者要 190ms。Redis 带来的收益不是新鲜度，只是跨 colo 共享。

### 3. 900s 对多数重接口是"死区"

要让命中率达到 70%，TTL 需约 `1.2 / λ`：

| 路由 | 70% 命中所需 TTL | 原 TTL | 差距 |
|---|---:|---:|---:|
| `/ak` | 约 15 min | 15 min | 刚好 |
| `/mc` | 约 85 min | 15 min | 短 5.7× |
| `/fgo` | 约 4.3 h | 15 min | 短 17× |
| `/umamusume` | 约 5.4 h | 15 min | 短 22× |

能覆盖这些流量的 TTL 已是小时级（快照语义），而小时级的跨 colo 快照应交给 KV + cron。

## 取舍

| 失去的能力 | 补偿 |
|---|---|
| 同 colo 60 到 900 秒的重复访问 | 边缘 TTL 直接取 900 秒，陈旧度不变，延迟从 190ms 降到 11ms |
| 跨 colo 冷启共享 | 暂不补偿；确实需要时用 KV 快照（与 `ics/*` 同一条已验证路径） |
| 上游 5xx 时的旧数据 | Workers Caching 的 `stale-if-error=86400` 提供 24 小时兜底 |

## 什么情况下才重新引入

四条**同时**满足才评估：

1. 存储与 Worker **同区域**，单命令 ≤ 30ms；
2. edge TTL 提到 300 到 900 秒后，仍有超过 30% 请求因 colo 冷启回源；
3. 单路由稳定在每小时 20 到 50 次请求以上，当时 `/ak` 是 4.9 次/小时；
4. 有跨 colo 的一致性问题无法用 edge 或 KV 表达。到那时优先评估 Durable Objects。

## 相关

- [[01-Engineering/caching-strategy|缓存策略]]
- [[01-Engineering/operations-runbook|运行与排障手册]]
