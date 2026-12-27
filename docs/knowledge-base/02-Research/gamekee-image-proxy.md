---
title: Gamekee 图片代理可行性
tags:
  - research
  - gamekee
  - image
  - cloudflare-workers
created: 2026-12-26
updated: 2026-12-27
---

# Gamekee 图片代理可行性

## 结论

Gamekee 图片 CDN 前有 Tencent Cloud EdgeOne 防护。直连 `cdnimg-v2.gamekee.com` 时：

- 带 `Referer: https://www.gamekee.com/` 返回 200，约 0.13s 到 0.47s。
- 不带 Referer、带 `gamekee.com`、本地开发域名或 Pages 域名 Referer 时，返回 567 和 EdgeOne 拦截页。
- Chromium 的 `<img referrerpolicy="no-referrer">` 实测触发 `onerror`，自然尺寸为 0，因此不能绕过。
- `wsrv.nl` 无法取到该图片，返回 404。

因此前端必须使用服务端代理。推荐 `GET /gamekee-img?url=<encoded>`：

1. 只允许 `cdnimg-v2.gamekee.com`、`cdnimg.gamekee.com`，且必须 HTTPS；拒绝 URL 凭据、非默认端口和上游重定向。
2. Worker 上游请求带 `Referer: https://www.gamekee.com/`，并保留上游图片 `Content-Type`。
3. 仅上游 200、非空 body 且 `Content-Type` 为受支持的位图类型时返回图片；允许 `image/avif`、`image/gif`、`image/jpeg`、`image/png`、`image/webp`、`image/apng`，拒绝 SVG。成功响应带 `X-Content-Type-Options: nosniff`。
4. 使用 Workers Caching，浏览器和边缘 TTL 均为 86400 秒，缓存头同时包含 `stale-while-revalidate=300, stale-if-error=86400`；缓存键只保留规范化后的目标 `url`，忽略无关 query 参数和 fragment。
5. 上游超时 10 秒，非 2xx、空 body、非图片和 SVG 均不进入缓存，失败响应显式 `no-store`。
6. `wsrv.nl` 对 Gamekee CDN 返回 404，因此该路由不配置第三方回退。

## 历史方案

旧方案使用 `gamekee.luckluck.dpdns.org/gamekee` 自建 nginx 反代。DNS 仍解析到 `155.103.158.111`，但连接超时（实测 15 秒无响应），不可用。

旧 Worker `POST /gamekee-img` 接收任意 URL 并转发，存在 SSRF/开放代理风险；响应没有 CORS、`Cache-Control` 或 `Content-Type` 保证。生产实测三次约 1.9s 到 3.0s，且没有缓存。

## 验证记录

- 直连 CDN 带 Referer：200，152377 字节，`Content-Type: image/png`。
- 直连 CDN 无 Referer：567，EdgeOne 拦截页。
- 旧反代：DNS 有解析，连接超时。
- `POST /gamekee-img`：200，152377 字节，无缓存头。
- `wsrv.nl`：404。
- `images.weserv.nl`：404。
- `cdnimg.gamekee.com` 与 `cdnimg-v2.gamekee.com` 都受 Referer 拦截影响。
- 2026-12-27 复测生产 Worker：GET 尚未部署返回 404；POST 返回 200（152377 字节，`image/png`），耗时 2.76 秒。
- 新 GET 路由：本地 Vitest 覆盖白名单、HTTPS、Referer、缓存头、非图片与错误分支。
- 空 body 与网络错误：本地 Vitest 确认返回 502 且显式 `no-store`，不会把空响应缓存一天。
- 安全边界：本地 Vitest 覆盖凭据、非默认端口和 `redirect: "manual"`；上游请求使用 `Accept-Encoding: identity`，避免图片代理被压缩协商干扰。
- 缓存集成本地验证：`shouldUseWorkerCache()` 按 pathname 命中 TTL 表，`workerCacheKey()` 只保留 `/gamekee-img` 的规范化 `url`；图片响应不经过 JSON body 校验，保留 `max-age=86400`、`stale-while-revalidate` 和 `stale-if-error`。
- 图片 `HEAD` 请求不进入 Workers Caching，避免冷请求落到 404 后被缓存；错误响应由缓存策略显式标记 `no-store`。
