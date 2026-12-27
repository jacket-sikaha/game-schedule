---
title: miHoYo 图片代理与回退
tags:
  - research
  - mihoyo
  - image
  - cloudflare-workers
created: 2026-12-27
updated: 2026-12-27
---

# miHoYo 图片代理与回退

## 结论

绝区零公告 Banner 位于 `sdk-webstatic.mihoyo.com/upload/ann/`。从部分网络直连时，TTFB 实测约 2.6–5.4 秒，图片本体约 376 KB，长尾请求经常在 10–20 秒后超时；本轮复测源站直连超过 30 秒仍未完成，而 `wsrv.nl` 约 1.2 秒返回。

Worker 已配置 `[placement] region = "aws:ap-east-1"`，部署后回源可能比本机更快，但不能假设所有请求都稳定。因此新增 `GET /mihoyo-img?url=<encoded>`：

1. 只允许 `sdk-webstatic.mihoyo.com`、`webstatic.mihoyo.com`，且必须使用 HTTPS。
2. 拒绝 URL 中的用户名/密码和非默认端口，上游请求使用 `redirect: "manual"`，不跟随重定向。
3. 优先请求固定的 `https://wsrv.nl/?url=<encoded target>`；缓存代理超时、网络错误或返回非 200 时，再回退到 miHoYo 源站。
4. 缓存代理请求不携带来源站点 Referer 或任何凭据，只接受 200、非空 body 和安全位图类型，超时为 6 秒；源站回退超时为 4 秒，冷路径最坏等待 10 秒。
5. 成功图片响应使用 `Cache-Control: public, max-age=86400, stale-while-revalidate=300, stale-if-error=86400`，并设置 `X-Content-Type-Options: nosniff`；浏览器和边缘缓存一天，错误响应显式 `no-store`。
6. 前端对 `/upload/ann/` 图片追加 `x-oss-process=image/resize,w_480/format,webp` 生成列表/悬浮缩略图，点击查看完整 Banner 时保留原图参数。

## 为什么优先使用缓存代理

图片属于首屏体验路径，实测 miHoYo 源站在部分网络下会长时间挂起。先把白名单内的图片 URL 交给 `wsrv.nl`，可以将冷路径从 6 秒以上降到约 1–2 秒；它失败时仍回退到 Worker 直连，避免单点依赖。

`wsrv.nl` 对公开的 miHoYo 图片 URL 实测可用，本轮原图约 90 KB、1.2 秒返回，960px WebP 约 32 KB、0.9 秒返回。Gamekee CDN 对 `wsrv.nl` 返回 404，所以 Gamekee 代理不配置该回退。

## 安全边界

- 白名单只匹配精确 hostname，不接受子域名或任意 URL。
- 不接受 `user:pass@host`、非默认端口、HTTP 和上游重定向，避免代理被用来访问非预期目标。
- 不把浏览器的 Cookie、Authorization 或站点 Referer 转发给上游或 `wsrv.nl`。
- 只有白名单校验通过的原图 URL 才会交给回退服务；回退服务地址固定，不随请求参数变化。
- 只允许安全位图类型：`image/avif`、`image/gif`、`image/jpeg`、`image/png`、`image/webp`、`image/apng`；`image/svg+xml` 会返回 502，避免 SVG 脚本进入同源代理。
- 回退响应仍必须通过 200、受支持图片类型和非空 body 校验，否则返回错误且不缓存。

## 前端接入

- `apps/web-frontend/src/services/note.ts`：`toMihoyoImageProxyUrl()` 统一生成 `/mihoyo-img` 地址，并给公告图片加 480px WebP 参数。
- `apps/web-frontend/src/pages/zzz.tsx`：绝区零页面通过上述 helper 转换 Banner。
- `apps/porcelain-frontend/src/utils/imageUrl.ts`：瓷白主题悬浮小图使用 480px WebP，点击 Ant Design Image 大图时使用完整原图。
- `apps/porcelain-frontend/src/components/ActivityTitleBanner.tsx`：悬浮小图与点击大图分别使用 `referrerPolicy="no-referrer"`。

## 部署与验证

部署顺序必须是 Worker 先、前端后。Worker 上线后验证：

- `GET /mihoyo-img?url=<encoded miHoYo image>` 返回 `200`、受支持的图片 `Content-Type`、`X-Content-Type-Options: nosniff` 和 86400 秒缓存头（含 `stale-if-error`）。
- 首请求记录耗时和 `Cf-Cache-Status`，确认缓存代理路径稳定；若 `wsrv.nl` 超时、网络错误或返回非 200，观察源站回退是否成功。
- `GET /gamekee-img?url=<encoded Gamekee image>` 返回 `200`、受支持的图片 `Content-Type` 和 86400 秒缓存头，且不会请求 `wsrv.nl`。
- 在绝区零、NIKKE、蔚蓝档案日服页面检查图片加载、悬浮缩略图和点击大图。

当前本地验证覆盖白名单、凭据/端口拒绝、手动重定向、Gamekee Referer、缓存头、非图片/错误响应、空 body、响应流取消，以及 miHoYo 缓存代理失败后回退源站。生产部署尚未执行。

## 相关

- [[02-Research/gamekee-image-proxy|Gamekee 图片代理可行性]]
- [[01-Engineering/caching-strategy|缓存策略]]
