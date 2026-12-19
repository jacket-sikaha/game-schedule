# AGENTS.md

本文件适用于 `Game-Events-Calendar` 仓库。优先阅读本文件、`README.md` 和 `docs/knowledge-base/00-Home/Home.md`，再开始修改代码。

## 工作区约束

- 项目是 pnpm + Turborepo monorepo，优先使用仓库声明的 pnpm 版本和各工作区已有脚本。
- 不要覆盖、移动或提交用户未明确要求处理的现有改动。
- 不在源码、配置、日志或提交信息中写入 token、密码、KV namespace secret 等凭据。
- 修改 Worker 配置后，使用 Wrangler 生成/更新类型，不要手工伪造绑定类型。
- 工作区里已有用户未暂存文件时，只处理当前任务相关路径。

## 代码地图

- `apps/web-frontend`：React/Vite 前端和自定义日历组件。
- `apps/cloudflare-backend`：Cloudflare Worker JSON API、游戏解析器和 Workers Caching 响应策略。
- `apps/cloudflare-backend/src/ical`：iCal 协议生成、KV 读取和 iCal 响应头。
- `apps/cloudflare-backend/scripts/generate-ics.mjs`：GitHub Actions 使用的 iCal 生成/发布脚本。
- `.github/workflows/refresh-ical.yml`：每 2 小时刷新单游戏 iCal 快照。
- `docs/knowledge-base`：项目知识入口、架构说明、运行手册和调研结论。

## iCal 约定

- iCal 是单游戏 `ics:v1:<game>` KV 快照，不生成总日历。
- `pcr` 已从 iCal 移除；原有 `/pcr` JSON API 和前端页面仍然保留。
- JSON API 使用官方 Workers Caching，入口是未缓存 gateway，只有 `ActivityCache` 开启缓存；`/ics/*`、POST 和未知路由走 `ActivityDirect`，不进入 Workers Caching。
- JSON API 的缓存命中由 Workers Caching 直接返回，未命中才执行 `ActivityCache` 并抓取上游；iCal 读取路径是 `ActivityDirect -> KV`，KV 未命中时才允许走现场生成兜底。
- 空 `data`、非 JSON 和非 2xx 响应必须显式 `no-store`；缓存响应使用 `stale-while-revalidate=300` 和 `stale-if-error=86400`。
- `/starrail` 和 `/endfield` 的上游请求超时为 10 秒，`/cbjq` 的列表和详情超时分别为 10 秒和 6 秒。修改慢路由时不能删除超时保护和 `/cbjq` 的 `runBatch` 并发 4。
- 活动 UID 必须稳定，不能使用随机数或当前时间戳。
- iCal 必须保持 CRLF、75 octets 折行、TEXT 转义和 UTC 输出。
- 修改生成器后运行 iCal 测试；修改 Worker 后运行 dry-run。

## 验证命令

```bash
# iCal 测试
cd apps/cloudflare-backend
pnpm exec vitest run src/__tests__/ical.test.ts --coverage.enabled=false

# 后端完整测试
pnpm test

# Worker 打包检查
pnpm build
```

Actions 刷新脚本需要 `ICS_CLOUDFLARE_API_TOKEN`（优先）、`CLOUDFLARE_ACCOUNT_ID` 和 `ICS_KV_NAMESPACE_ID`。KV token 需要 Workers KV Storage Edit 权限；不要把 token 放入仓库。

## 知识沉淀

新增架构、数据源或排障结论时，放入 `docs/knowledge-base`，并更新 `00-Home/Home.md`、`01-Engineering/Engineering.md` 或 `02-Research/Research.md` 中对应索引。不要只把结论留在聊天里。
