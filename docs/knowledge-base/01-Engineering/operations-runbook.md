---
title: 运行与排障手册
tags:
  - engineering
  - operations
  - runbook
created: 2026-11-30
updated: 2026-12-27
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

### KV TTL 与调度

KV 快照 TTL 为 24 小时（`ICS_KV_TTL_SECONDS`）。新鲜度由 Actions 每 2 小时重写保证；TTL 只是「Actions 连续失败多久数据仍在」的安全网，按实测 Actions 最差每天成功一次的标准留满 24 小时。

`refresh-ical.yml` 除 cron 外还有 push 触发：`generate-ics.mjs`、`src/ical/**` 或 workflow 自身变更时立即刷新 KV，不等下一个 cron 周期。历史教训：2026-12-22 GitHub Actions cron 延迟 6h19m 击穿旧的 6h TTL，`/ics/zzz` 现场生成又撞上游抖动，对 iOS 客户端返回过一次 502。

## Workers Caching 检查

### 调试头：X-Cache-Layer

gateway（`exports.default`）在 CORS / `X-Edge-Ingress` 之后给每个响应补 `X-Cache-Layer: ActivityCache | ActivityDirect`，标注这条请求被转发到了哪个出口（`src/index.ts` 的 `decorateResponse`）：

- `ActivityCache`：开启了 Workers Caching 的出口。GET/HEAD 且路由 TTL > 0 的请求走这里；边缘缓存命中时该出口的 `fetch` 不会执行，客户端看到的是平台返回的缓存响应 + gateway 补的头。
- `ActivityDirect`：非缓存出口。`/ics/*`、未知路由 404、POST 等走这里。

验证用法：`curl -sI https://…/naruto | findstr /i x-cache-layer`。该头只说明出口类型；边缘命中与否仍看 `Cf-Cache-Status`，两者叠加才是完整链路（`X-Cache-Layer: ActivityCache` + `Cf-Cache-Status: HIT` = 边缘缓存直接返回）。

查看响应头里的 `Cf-Cache-Status` 和 `Age`：

- `HIT` 表示直接使用缓存。
- `MISS` 表示没有缓存条目，Worker 执行了抓取。
- `EXPIRED` 表示缓存过期，Worker 重新生成成功。
- `UPDATING` 表示先返回旧副本，后台正在刷新。
- `STALE` 表示上游失败，返回了上次成功副本。
- `BYPASS` 表示响应不可缓存，例如返回了 `no-store`。

缓存命中时响应通常只有几毫秒到几十毫秒的 Worker 处理时间。部署后请求变慢时，先看 `Cf-Cache-Status` 是否变成 `MISS` 或 `EXPIRED`，再查上游请求耗时。`Cloudflare-CDN-Cache-Control` 会被 Cloudflare 消费，客户端只看到 `Cache-Control`。

`/starrail` 和 `/endfield` 的上游请求超时是 10 秒。`/starrail` 超时返回 500 和 `no-store`；`/endfield` 超时进入 catch 返回空数组，空 `data` 同样返回 `no-store`。这两个结果都不会写入缓存。旧的 `cache-key.gebc.*` 请求应保持为 0。

`/cbjq` 的列表请求超时为 10 秒，单条详情请求超时为 6 秒。详情通过 `runBatch` 并发 4 拉取，单条详情失败会跳过，其余活动继续返回；全部详情失败时返回 500。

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

Workflow 的 job 超时为 20 分钟，单游戏最多 3 次尝试，避免重试耗尽 job 时间。

### iCal 报 `Generated calendar contains zero events`

`/fgo`、`/endfield` 等接口返回 200 但 `data` 为空，通常是上游瞬时失败或结构漂移
被解析层吞成空数组，不是 iCal 生成器本身的问题。当前处理：

- Workers Caching 不缓存空 `data`，响应返回 `Cache-Control: no-store`；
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
2. iCal 响应的 `Cache-Control`，当前为 `max-age=1800` 加 `stale-while-revalidate=21600`
3. 日历客户端自己的刷新间隔

## 发布检查

1. 运行后端测试。
2. 运行 `wrangler deploy --dry-run`。
3. 部署 Worker。
4. 手动运行 `Refresh iCal Snapshots`。
5. 用未缓存的 `/ics/<game>?cachebust=...` 请求验证 KV 读取。
6. 用 ETag 条件请求验证 304。
7. 请求 `/starrail`、`/endfield`，检查 `Cf-Cache-Status`、`Age`、状态码和 Worker Logs 中的超时情况。

## Cloudflare Pages 双前端

两个前端分别构建、分别发布，不能共用同一个 Pages 项目：

| 前端 | Pages 项目 | 生产地址 |
| --- | --- | --- |
| 青花瓷主题 `apps/porcelain-frontend` | `gameevent-porcelain` | https://ge.lee-sikaha.cloudns.ch/ |
| 旧版 `apps/web-frontend` | `gameevent-frontend` | https://ge.sikaha.dpdns.org/ |

发布 workflow 会先执行 `pnpm build:frontends`，确认两个前端都构建成功后再依次部署。`ge.lee-sikaha.cloudns.ch` 的 CNAME 必须指向 `gameevent-porcelain.pages.dev`，不能再指向旧项目。

`ge.sikaha.dpdns.org` 是旧版 `apps/web-frontend`（Pages 项目 `gameevent-frontend`）的自定义域名。`sikaha.dpdns.org` 这个 zone 的公共 NS 是 `hal.ns.cloudflare.com` / `magali.ns.cloudflare.com`，整域托管在 Cloudflare，不需要任何 ClouDNS 侧的按子域 NS 委派：在 zone `sikaha.dpdns.org` 建 `CNAME ge -> gameevent-frontend.pages.dev`（Proxied，橙色云），再在 Pages 项目的 Custom domains 里加 `ge.sikaha.dpdns.org`，等状态变 active 即可。此前的 `oldge.lee-sikaha.cloudns.ch` 已下线：Pages 自定义域与 CORS 白名单已移除，Cloudflare DNS 里的 `oldge` CNAME 记录也已删除；`lee-sikaha.cloudns.ch` 的权威 DNS 仍是 ClouDNS（`ns51~ns54.cloudns.net`），其 `* CNAME dns.lee-sikaha.cloudns.ch` 通配会劫持未单独委派的子域，Cloudflare 侧记录对公共解析不可见，Pages 验证一直报 `CNAME record not set`、访问 522；该域下只有 `ge`、`gebc`、`dns` 这类在 ClouDNS 单独加过 NS 记录（`amber.ns.cloudflare.com` / `chris.ns.cloudflare.com`）的名字能走通。`gee.lee-sikaha.cloudns.ch` 曾指向旧项目，Pages 侧已 deactivated，不再作为入口。

新增或更换前端访问域名时，必须把新 origin（`https://<域名>`）加进 `apps/cloudflare-backend/src/common/cors.ts` 的 `origin` 白名单并重新部署 Worker `gebackend`，否则页面能打开，但 JSON API 响应不带 `Access-Control-Allow-Origin`，浏览器会拦截请求。

如果本次改动包含 Worker 图片代理，必须先部署 Worker，再发布前端。否则前端生成的 `/mihoyo-img`、`/gamekee-img` 地址会返回 404。

## 相关

- [[00-Home/project-map|项目地图]]
- [[01-Engineering/system-overview|系统架构与数据链路]]
- [[02-Research/ical-feasibility|iCal 订阅可行性分析]]
