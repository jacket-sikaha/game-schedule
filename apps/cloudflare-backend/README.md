# Game-Events-Calendar 后端

Cloudflare Worker 代理游戏官网、Wiki 和社区 API 的请求，把结果整理为统一的 `CalendarActivity[]` JSON，并提供单游戏 iCal 订阅和只读远程 MCP 服务。

## 关键入口

- `src/index.ts`：未缓存 gateway、缓存内层 `ActivityCache` 和旁路内层 `ActivityDirect`。
- `src/router.ts`：游戏 JSON 路由、iCal 路由和 MCP 路由。
- `src/common/cache-policy.ts`：各路由的 Workers Caching TTL。
- `src/common/edge-cache.ts`：缓存判定和响应头。成功响应使用 `stale-while-revalidate=300` 和 `stale-if-error=86400`。
- `src/common/http.ts`：上游请求，默认要求 `br` 或 `gzip` 压缩。
- `src/ical/`：iCal 生成、KV 快照、ETag、304 响应和共享的 `loadGamePayload()`。
- `src/mcp/`：无状态 Streamable HTTP MCP、`list_games`、`get_events` 和入口限流。
- `scripts/generate-ics.mjs`：GitHub Actions 使用的 iCal 刷新脚本。

## MCP

`POST /mcp` 提供无状态 Streamable HTTP MCP。入口走 `ActivityDirect`，不经过 Workers Caching。所有 MCP 响应都带 `Cache-Control: no-store`。限流绑定 `MCP_RATE_LIMITER` 为每 60 秒允许 60 次请求。生产 429 尚未触发，限流效果仍未验证。详细说明见 [../../docs/knowledge-base/01-Engineering/mcp-service.md](../../docs/knowledge-base/01-Engineering/mcp-service.md)。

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

`pnpm build` 只执行 `wrangler deploy --dry-run`。修改 `wrangler.toml` 后运行 `pnpm types` 更新 `worker-configuration.d.ts`。当前 JSON 缓存使用 Workers Caching。`/ics/*` 和 `POST /mcp` 不进入 Workers Caching。
