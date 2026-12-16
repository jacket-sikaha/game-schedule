# Game-Events-Calendar 后端

Cloudflare Worker 负责代理游戏官网、Wiki 和社区 API 的请求，把结果整理为统一的 `CalendarActivity[]` JSON，并提供单游戏 iCal 订阅。

## 关键入口

- `src/index.ts`：未缓存 gateway、缓存内层 `ActivityCache` 和旁路内层 `ActivityDirect`。
- `src/router.ts`：游戏 JSON 路由和 iCal 路由。
- `src/common/cache-policy.ts`：各路由的 Workers Caching TTL。
- `src/common/edge-cache.ts`：缓存判定和响应头。成功响应使用 `stale-while-revalidate=300` 和 `stale-if-error=86400`。
- `src/common/http.ts`：上游请求，默认要求 `br` 或 `gzip` 压缩。
- `src/ical/`：iCal 生成、KV 快照、ETag 和 304 响应。
- `scripts/generate-ics.mjs`：GitHub Actions 使用的 iCal 刷新脚本。

## 常用命令

```bash
cd apps/cloudflare-backend
pnpm dev
pnpm test
pnpm type-check
pnpm build
pnpm types
pnpm deploy
pnpm ics:refresh
```

`pnpm build` 只执行 `wrangler deploy --dry-run`。修改 `wrangler.toml` 后运行 `pnpm types` 更新 `worker-configuration.d.ts`。当前 JSON 缓存使用 Workers Caching，`/ics/*` 不进入 Workers Caching。
