---
title: 缓存策略
tags:
  - engineering
  - caching
  - performance
updated: 2026-12-27
---

# 缓存策略

JSON API 使用 Cloudflare 官方 Workers Caching。TTL 表放在 `apps/cloudflare-backend/src/common/cache-policy.ts`。缓存判定和响应头写在 `apps/cloudflare-backend/src/common/edge-cache.ts`。入口拆分在 `apps/cloudflare-backend/src/index.ts`。

## 请求链路

1. 请求先进入默认导出的 gateway。[wrangler.toml](../../../apps/cloudflare-backend/wrangler.toml) 关闭了 gateway 的缓存，因此每个请求都会执行 gateway。
2. gateway 处理 `OPTIONS` 预检，并按当前请求的 `Origin` 计算 CORS 响应头。
3. gateway 调用 `shouldUseWorkerCache()` 判断是否走缓存。只有 `GET` 或 `HEAD`，且路径在 TTL 表中大于 0 时，才调用 `ctx.exports.ActivityCache`。
4. gateway 给 `ActivityCache` 传入 `cf.cacheKey = workerCacheKey(request)`。JSON API 的缓存键是 pathname，所以 `?cb=` 等参数不会生成新缓存条目；`/gamekee-img` 和 `/mihoyo-img` 只保留规范化后的目标 `url`，忽略无关 query 参数和 fragment。host 不进入 Workers Caching 的缓存键。
5. 可缓存请求在进入 `ActivityCache` 前先经过 Workers Caching。命中时平台直接返回缓存响应，`ActivityCache` 和 router 都不执行。未命中时 `ActivityCache` 调用 router，router 执行对应游戏路由，并在 `finally` 阶段调用 `applyWorkerCachePolicy()` 写响应头。
6. `/ics/*`、`POST` 请求、未知路由和不在 TTL 表中的路径由 gateway 调用 `ActivityDirect`。`ActivityDirect` 在 Wrangler 配置中关闭缓存，因此跳过 Workers Caching 的层查找。
7. 响应返回 gateway 后，gateway 再补 CORS 和 `X-Edge-Ingress`。CORS 不写进缓存内层，避免某个 Origin 的响应头随共享缓存返回给其他 Origin。

## Wrangler 配置

| 配置 | 当前值 | 作用 |
| --- | --- | --- |
| `compatibility_date` | `2025-11-17` | `ctx.exports` 从该日期起默认启用 |
| `compatibility_flags` | `["nodejs_compat"]` | Node 兼容层 |
| `[cache] enabled` | `true` | 打开 Workers Caching |
| `cross_version_cache` | `false` | 新部署使用独立缓存，回滚版本会恢复旧版本配置 |
| `exports.default.cache.enabled` | `false` | gateway 每次执行 |
| `exports.ActivityCache.cache.enabled` | `true` | 可缓存路由进入 Workers Caching |
| `exports.ActivityDirect.cache.enabled` | `false` | 旁路路由不查询缓存 |

## 响应头

| 响应类型 | `Cache-Control` | `Cloudflare-CDN-Cache-Control` |
| --- | --- | --- |
| TTL 表内的 2xx JSON，且 `data` 不是空数组 | `public, max-age=0` | `public, max-age=<300\|900>, stale-while-revalidate=300, stale-if-error=86400` |
| 图片代理成功响应 | `public, max-age=86400, stale-while-revalidate=300, stale-if-error=86400` | `public, max-age=86400, stale-while-revalidate=300, stale-if-error=86400` |
| 空 `data` 数组 | `no-store` | 删除 |
| 非 2xx、非 JSON、JSON 解析失败 | `no-store` | 删除 |
| TTL 表外路径，包括 `/ics/*` | 不修改，由路由自己设置 | 不修改 |

浏览器端使用 `max-age=0`，前端通过 react-query 刷新数据。边缘缓存使用优先级更高的 `Cloudflare-CDN-Cache-Control`，该响应头由 Cloudflare 消费，不返回给客户端。

不要添加 `s-maxage`、`must-revalidate` 或 `proxy-revalidate`。这些指令会禁用 `stale-while-revalidate` 和 `stale-if-error`。

`stale-while-revalidate=300` 让过期请求先拿旧副本，再由 Cloudflare 在后台刷新。2026-12-16 的生产实测中，`/endfield` 在缓存年龄 317 秒时返回 `200`、`Cf-Cache-Status: UPDATING` 和 `Age: 317`；11 秒后再次请求返回 `200`、`Cf-Cache-Status: HIT` 和 `Age: 9`，说明后台刷新已完成。

`stale-if-error=86400` 在 Worker 返回 5xx 或抛错时使用上次成功副本，最多覆盖过期后 24 小时。这个配置替代了旧的独立 stale cache key。

`Cloudflare-CDN-Cache-Control` 的 TTL 之后还有 300 秒的 `stale-while-revalidate` 窗口，因此数据在正常刷新前的最大陈旧时间比 TTL 多 300 秒。当前 TTL 为 300 秒或 900 秒，对应最大陈旧窗口为 600 秒或 1200 秒。发生上游错误时，`stale-if-error` 的兜底窗口仍为 24 小时。

## 空响应和错误

Workers Caching 会对没有 `Cache-Control` 的 200 响应应用 2 小时启发式缓存。不能靠省略响应头来跳过缓存，必须显式返回 `no-store`。

空 `data` 数组不进入缓存。上游瞬断常被解析成 `200 + []`，如果写入缓存，前端和 iCal 刷新会持续拿到空结果。当前 `applyWorkerCachePolicy()` 会给这类响应设置 `Cache-Control: no-store`。

非 2xx、非 JSON、JSON 解析失败和非 GET/HEAD 响应同样设置 `no-store`。`/starrail` 的 10 秒超时返回 500，响应不会被缓存，但已有的过期缓存条目仍可由 `stale-if-error` 兜底。

## TTL 策略

| 路由 | 边缘 TTL | 依据 |
| --- | ---: | --- |
| `zzz`、`genshin`、`starrail`、`ba`、`ba-jp`、`nikke`、`cbjq`、`nte`、`pcr` | 300 秒 | 单次上游，冷路径通常小于 2 秒 |
| `fgo`、`umamusume`、`ak`、`mc`、`pns` | 900 秒 | 列表加详情或多次上游请求，原 L2 陈旧上界为 900 秒 |
| `endfield` | 900 秒 | 上游偶发挂起、主客户端每小时轮询一次；对齐轮询间隔以减少回源暴露（2026-12-18 生产数据 13/65 次命中 10 秒超时） |
| `ics/*` | 0 | iCal 模块使用 KV 快照和 ETag，不进入 Workers Caching |
| `gamekee-img` | 86400 秒 | Gamekee 图片按资源 URL 缓存；浏览器端同样允许缓存 86400 秒 |
| `mihoyo-img` | 86400 秒 | miHoYo 图片按资源 URL 缓存；优先 `wsrv.nl`，失败时回退源站直连 |

`getCacheTtl()` 只匹配 TTL 表中的完整路径，不做前缀匹配。新增或调整路由时，只改 `cache-policy.ts` 和对应测试。

`/gamekee-img` 和 `/mihoyo-img` 只保留规范化后的目标 `url` 作为图片缓存键。它们只接受 HTTPS、精确白名单 hostname、默认端口，不允许 URL 凭据或上游重定向，并要求上游返回 200、非空 body 与受支持的位图类型（`image/avif`、`image/gif`、`image/jpeg`、`image/png`、`image/webp`、`image/apng`）；SVG 和其他类型会被拒绝，成功响应带 `X-Content-Type-Options: nosniff`。失败响应返回 400/403/502（网络错误或超时为 5xx）并显式 `no-store`。`/mihoyo-img` 优先请求固定的 `wsrv.nl`，超时、网络错误或非 200 时回退到源站直连；两条路径都经过相同图片校验。两者都不使用 JSON 缓存策略，而是由 `applyImageCachePolicy()` 写入图片响应头。

## 慢路由保护

| 路由          | 代码                                                         | 行为                                                                                                 |
| ----------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `/starrail` | `src/router.ts` 中的 `STARRAIL_UPSTREAM_TIMEOUT_MS = 10_000` | 上游超过 10 秒会中止请求。超时进入路由 catch，返回 500 和 `no-store`。过期缓存存在时由 Workers Caching 的 `stale-if-error` 返回旧数据。 |
| `/endfield` | `src/endfield/index.ts` 中的 `UPSTREAM_TIMEOUT_MS = 4_000`，最多重试 1 次 | 2026-12-18 生产数据显示 `api.fz.wiki` 间歇挂起，原 10 秒超时被 catch 吞成空数组，无法触发 `stale-if-error`。现在超时/网络错误会抛出 500，交给缓存层兜底；正常响应通常小于 1 秒 |
| `/umamusume` | `src/umamusume/util.ts` 中的 `LIST_TIMEOUT_MS = 8_000` | 详情已有 6 秒超时与重试；2026-12-18 生产数据显示列表请求是唯一无上限的调用 |
| `/genshin`  | `src/router.ts` 和 `src/genshin/announcement.ts`            | 正文请求预算为 3000 毫秒，不重试。正文失败时回退公告列表。                                                                   |
| FGO、优俊少女    | `src/fgo/util.ts`、`src/umamusume/util.ts`                  | 详情请求使用 `runBatch`，并发上限为 4，单条请求有超时，单条失败不影响其余活动。                                                     |
|             |                                                            |                                                                                                    |

`/cbjq` 的列表请求超时为 10 秒，单条详情请求超时为 6 秒。详情通过 `runBatch` 并发 4 拉取，单条详情失败会跳过，全部详情失败时仍抛出错误。

## 缓存键和版本

Workers Caching 的默认缓存键包含入口、path、query、`ctx.props` 和 Worker 版本；host 不进入缓存键。当前 gateway 会通过 `cf.cacheKey = workerCacheKey(request)` 显式替换默认键中的 path/query：普通 JSON API 只保留 pathname，因此不同 host 和带 `?cb=` 的请求会共享同一个缓存条目；图片代理则只保留规范化后的目标 `url` query，忽略无关参数和 fragment，避免不同图片互相覆盖。

`cross_version_cache = false` 表示每次部署的缓存互相隔离。新版本冷启动，旧版本缓存不会继续返回。关闭缓存不会自动清理已有条目；需要主动清理时使用 `ctx.cache.purge()`。

可缓存请求未命中时，gateway 和 `ActivityCache` 各执行一次，Worker invocation 计数会高于客户端请求数。命中时 `ActivityCache` 不执行，gateway 仍会执行，用于处理 CORS 和诊断头。

## 验证

本地 Vitest 验证缓存路径判断、响应头、空数据回退、超时处理，以及图片代理的空 body、5xx 响应流取消和回退失败分支。`wrangler dev` 也能验证 gateway 到 `ctx.exports` 的调用和响应头。两者都不模拟 Workers Caching 的命中、后台刷新和分层缓存行为，因此上线后需要看真实响应的 `Cf-Cache-Status` 和 `Age`。

2026-12-16 的生产校验结果：

- `/endfield`：缓存年龄 317 秒时返回 `200`、`CF-Cache-Status: UPDATING`；11 秒后返回 `200`、`CF-Cache-Status: HIT`、`Age: 9`。
- `/starrail`：上游挂起时在约 10.0 秒返回 `500`、`CF-Cache-Status: BYPASS`、`Cache-Control: no-store`。
- `/endfield` 超时请求在约 10.0 秒返回 `200`，随后正常请求在 2.18 秒填充缓存，下一次命中缓存。
- 旧的 `cache-key.*` 内部请求已经为 0。

## 历史

旧实现使用 `caches.default` 手动 `match` 和 `put`，并生成 `/__cache/*` 与 `/__stale/*` key。内部 `cache-key.*` host 在 2026-12-15 上午的 8 小时窗口里仍有 88 次 504，共 320 次请求。2026-12-15 切换到官方 Workers Caching 后，这个 host 的请求归零。

2026-12-16 增加 `stale-while-revalidate=300`，并给 `/starrail`、`/endfield` 加上游 10 秒超时。Redis 已在 2026-12 删除，原因见 [[01-Engineering/redis-removal-decision|去掉 Redis 的决策记录]]。
2026-12-18 把 `/endfield` 上游超时从 10 秒缩短为 4 秒并加一次重试；失败语义从“吞错返回空数组”改为“抛出 500”，让 `stale-if-error` 用旧副本兜底。同时 `/endfield` TTL 从 300 秒调整到 900 秒，`/umamusume` 列表请求补上 8 秒超时。
2026-12-27 新增 `/gamekee-img` 与 `/mihoyo-img` 图片代理：使用精确域名白名单、禁止上游重定向、限制安全位图类型，图片缓存一天并带 `stale-if-error`；图片 `HEAD` 绕过缓存入口，错误响应显式 `no-store`。

## 相关

- [[01-Engineering/redis-removal-decision|去掉 Redis 的决策记录]]
- [[01-Engineering/system-overview|系统架构与数据链路]]
- [[01-Engineering/operations-runbook|运行与排障手册]]
- [[02-Research/mihoyo-image-proxy|miHoYo 图片代理与回退]]
