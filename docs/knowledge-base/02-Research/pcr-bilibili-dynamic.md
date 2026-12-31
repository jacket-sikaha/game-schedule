---
title: PCR（公主连结国服）接入 B 站官方动态
tags:
  - research
  - pcr
  - bilibili
  - data-source
  - kv
created: 2026-12-31
updated: 2026-12-31
---

# PCR（公主连结国服）接入 B 站官方动态

> 调研时间：2026-12-29 ~ 2026-12-31。数据样本：B 站官方号 uid `353840826`「公主连结ReDive」过去一年 48 页共 960 条 opus（`.research/pcr/evidence/year/`），以及 GitHub Actions runner 实测（`.research/pcr/evidence/actions/run2/extracted/pcr-bili-actions-probe.json`）。
> 完整调研：`.research/pcr/report.md`；决策备忘录：`.research/pcr/arena/synthesized.md`。

## 结论

旧的社区源 satroki 的 cn 数据已经清空，官网公告接口和 TapTap 官方动态在 2026 年 4–5 月停更，**B 站官方号「公主连结ReDive」动态是国服唯一仍在更新的官方文字渠道**。`/pcr` 因此换源为 B 站动态，并采用「**GitHub Actions 定时抓取 → 写 KV 快照 `pcr:v1:snapshot` → Worker `/pcr` 只读 KV**」的架构：Worker 不直连 B 站，B 站的风控只落在 Actions runner 这一处。

- 过去一年 960 帖中解析出 **396 帖 / 487 行**（多区间展开后）；帖子级时间精度 `exact 269 / anchor 126 / date 1`。
- 刷新只保留最近 **90 天**发布的帖子；以 2026-12-31 为基准得到 **91 帖 / 115 行**。
- 全年只有 **1 条**多区间锚点解析不了（`1212149724289695745` 的 `6/12 更新后~6/16 04:59`），按「不猜」原则丢弃该区间，该帖其余 3 个区间保留。
- 每条输出带 `precision`（`exact` / `anchor` / `date`）与 `category`，前端可据此展示「约 / 待定」，不把推断时间冒充精确时间。
- **`/pcr` 仍然只出 JSON，不进 iCal、不进 MCP**，原有 `/pcr` 页面保留。
- 主要风险是 B 站没有 SLA 且限流（`-352`）真实存在；Actions 连续 7 天每 2 小时刷新的长期成功率还需要观察（见「风险与待验证」）。

## 0. 为什么换源

| 渠道 | 实测（2026-12-29 ~ 12-30） | 结论 |
| --- | --- | --- |
| satroki 社区源 `https://pcr.satroki.tech/api/Manage/GetEvents?s=cn` | HTTP 200，body 为 `[]`；`s=tw`、`s=cn&lang=cn` 同样为空 | cn 数据已空，站点首页还在但不是解析结构问题 |
| 官网 B 站公告接口（`gameExtensionId=267` / `gameBaseId=102216`） | 最新条目 `ctime` 2026-04-30 14:55「黄金周纪念礼物发放」；2026-05-01 起无新条目 | 停更；同期 2026-07 仍在出安装包，说明公告迁到了别的渠道 |
| TapTap 官方动态（`feed/v7/by-group?group_id=163394&type=official`） | 最新 2026-05-08 16:30 | 与官网同期停更 |
| 游戏圈 / 游戏内公告 | 匿名可访问范围内没有公开 JSON 入口 | 不可用 |
| B 站专栏 `x/space/article` | 200，count=308，可翻页 | 71 条样本里起止时间齐全 0 条，列二期，不进 MVP |
| **B 站官方动态 uid `353840826`「公主连结ReDive」** | 最新动态 2026-12-30 08:30，正文带完整活动时间 | **唯一仍在更新的官方文字渠道，采用** |

换源前线上 `/pcr` 是一个空壳：旧 `router.ts` 的 `/pcr` 直接返回 `{ code: 200, data: [] }`（读 `VITE_PCR_API` 的代码已被注释掉）。所以这次不是修旧适配器，而是换数据源重做。

## 1. 架构

```text
GitHub Actions  .github/workflows/refresh-pcr.yml
  cron '43 */2 * * *'（UTC，每 2 小时）+ push（workflow / refresh-pcr.mjs / src/pcr/**）+ workflow_dispatch
        │
        ▼
apps/cloudflare-backend/scripts/refresh-pcr.mjs   （pnpm --filter @game-calendar/cloudflare-backend pcr:refresh）
  ① 读旧快照 pcr:v1:snapshot，取 meta.fetched 做增量
  ② 翻 opus/feed/space 列表，按 opus id 内嵌时间戳判断是否出窗口
  ③ 窗口内新 opus 逐条调 detail（节流 ≥ PCR_DETAIL_DELAY_MS）
  ④ mapPcrPosts() 解析成 items[]
  ⑤ 写回 KV pcr:v1:snapshot（TTL 30 天）
        │
        ▼
Worker  GET /pcr → getPcrResponse(env) → ICS_KV.get('pcr:v1:snapshot', { cacheTtl: 300 })
        → 只保留 end_time ≥ now − 45 天 → { code: 200, data: items, ...(stale ? { stale: true } : {}) }
```

### 1.1 快照与 KV

- KV 复用现有 `ICS_KV` 命名空间，key 为 **`pcr:v1:snapshot`**，与 iCal 的 `ics:v1:<game>` 互不影响。
- 快照结构：

```json
{
  "generatedAt": "2026-12-31T00:43:00.000Z",
  "windowDays": 90,
  "items": ["…同 /pcr 的 data[]…"],
  "meta": {
    "fetched": { "<opusId>": { "pubTs": 0, "content": "…", "cover": null } },
    "pages": 0,
    "detailsFetched": 0,
    "detailsFailed": 0,
    "errors": [],
    "categories": {},
    "precision": {}
  }
}
```

- 写入 TTL：`PCR_KV_TTL_SECONDS = 2592000`（30 天）。刷新失败时旧快照仍在，可继续兜底。
- 读取：`kv.get(PCR_SNAPSHOT_KEY, { type: 'text', cacheTtl: 300 })`，与 iCal 读路径一致。

### 1.2 响应与新鲜度

- 正常：`{ code: 200, data: items }`，响应头 `X-PCR-Source-Refreshed-At: <generatedAt>`。
- 响应窗口：快照是 90 天回填，接口只返回最近 45 天内仍在进行 / 刚结束的活动（`PCR_RESPONSE_WINDOW_DAYS = 45`，口径 `end_time ≥ now − 45 天`，`end_time` 按 +08:00 解析；进行中与未来活动都保留，`end_time` 缺失或不合法视为无法确认而丢弃）。窗口按回源请求时间计算（`/pcr` 边缘缓存 TTL 300 秒，最多约 5 分钟粒度），不依赖快照重写；过滤后为空时返回空 `data`，由缓存策略标 `no-store`。
- `generatedAt` 距今超过 7 天（`PCR_STALE_AFTER_MS`）或无法解析：body 追加 `stale: true`，响应头加 `X-PCR-Stale: true`，数据仍是最后一次成功的结果。
- 空/异常统一 `{ code: 200, data: [] }`：`ICS_KV` 未绑定、KV 读抛错、快照不存在、JSON 损坏、`items` 为空。空 `data` 会被现有 `applyWorkerCachePolicy` 显式标成 `no-store`。
- 缓存：不自己写 `Cache-Control`，沿用 `apps/cloudflare-backend/src/common/cache-policy.ts:22` 的 `pcr: 300`（配合 `stale-while-revalidate=300`、`stale-if-error=86400`），不新增缓存契约。
- Worker 路由：`apps/cloudflare-backend/src/router.ts` 的 `.get('/pcr', (_, env) => getPcrResponse(env as PcrEnv))`；实现位于 `apps/cloudflare-backend/src/pcr/index.ts`。

### 1.3 刷新任务

- 触发：cron `43 */2 * * *`（UTC，避开整点）、push 路径过滤（workflow 自身、`scripts/refresh-pcr.mjs`、`src/pcr/**`）、`workflow_dispatch`。
- 并发：`concurrency: refresh-pcr-snapshot`，`cancel-in-progress: false`，不打断正在跑的刷新。
- 运行环境：`ubuntu-latest`，超时 40 分钟，Node 22 + pnpm，`permissions: contents: read`。
- 凭据（全部来自仓库 Secrets，不落盘、不进日志）：`CLOUDFLARE_ACCOUNT_ID`、`ICS_CLOUDFLARE_API_TOKEN`（优先，Workers KV Storage Edit）/ `CLOUDFLARE_API_TOKEN`（迁移期兜底）、`ICS_KV_NAMESPACE_ID`。
- 可调环境变量：`PCR_WINDOW_DAYS=90`、`PCR_DETAIL_DELAY_MS=2600`、`PCR_MAX_PAGES=40`；脚本另支持 `PCR_DRY_RUN=1` 只解析不写 KV。
- 失败策略：
  - `items` 为空（抓取全挂或解析全空）→ **不覆盖旧快照**，`exitCode = 1`；
  - 部分 `errors`（列表页或个别 detail 失败）但 `items` 非空 → 照常写快照，`exitCode = 1` 让 Actions 标红；
  - 每次运行打印 `pcr_refresh_summary`（pages / listed / posts / reused / detailsFetched / detailsFailed / items / categories / precision / errors）并写入 `GITHUB_STEP_SUMMARY`。

## 2. 抓取与风控

### 2.1 接口

| 用途 | 接口 | 要点 |
| --- | --- | --- |
| 列表 | `https://api.bilibili.com/x/polymer/web-dynamic/v1/opus/feed/space?host_mid=353840826&page=N&offset=<上一页 data.offset>&type=all` | 每页 20 条，`content` 是完整正文（含换行、`■` 小标题）、`cover`、`has_more`/`offset` 翻页；**没有发布时间字段**（`pub_time` 恒为空） |
| 详情 | `https://api.bilibili.com/x/polymer/web-dynamic/v1/detail?timezone_offset=-480&id=<opusId>&features=itemOpusStyle` | 取 `modules.module_author.pub_ts`（秒级）与正文 |

- 发布时间推导：opus id 高 32 位是秒级时间戳（相对 `1498838400` 的偏移），`opusIdToTimestamp()` 不调 detail 就能判断帖子是否已出窗口 → 列表翻到「本页最后一条早于窗口起点」即停，同时受 `has_more`、`offset` 不变、`PCR_MAX_PAGES` 约束。
- 被否决的 `feed/space`（`host_mid=353840826`）：Actions runner 上无 cookie 与预热后各 3 次全部 `412 / -412 request was banned`，所以只用 `opus/feed/space` + `detail`。

### 2.2 匿名预热、节流与重试

- 预热：`GET https://www.bilibili.com/` → 900ms → `GET https://space.bilibili.com/353840826/dynamic` → 900ms，手动跟 302（`redirect: 'manual'`，最多 6 跳）收集每一跳的 `Set-Cookie`（`buvid3`、`b_nut`、`X-BILI-SEC-TOKEN` 等）；412 也照收 cookie、不抛错。
- 请求头：Chrome/131 UA、`Accept-Language: zh-CN,zh;q=0.9`，API 请求带 `Referer: https://space.bilibili.com/353840826/dynamic` 与 `Origin: https://space.bilibili.com`。
- 判定成功：HTTP 200 且业务 `code === 0`。
- 重试：失败后 `sleep(2500 * attempt)` → 重新 warmup → 再试，最多重试 2 次（共 3 次尝试）；仍失败记入 `errors`。
- 节流：detail 逐条间隔 ≥ `PCR_DETAIL_DELAY_MS`（2600ms），列表翻页同样间隔。
- 增量：旧快照 `meta.fetched` 缓存已取过详情的 opus（`pubTs / content / cover`），命中就不再调 detail，只给新出现的 opus 补详情；写回时只保留窗口内的缓存，旧条目自然淘汰。每 2 小时通常只有 0–2 条新动态，绝大多数请求只翻列表。
- 实测（Actions runner，2026-12-30）：`opus/feed/space` p1/p2 各 20 条 `200 / code 0` 且无重叠；`detail` 40/40 首次尝试即成功，`pub_ts` 40/40。
- Worker 出口 IP 风控比 Actions runner 更严，这是 Worker 不直连 B 站的直接原因。

## 3. 解析规则

解析器：`apps/cloudflare-backend/src/pcr/parser.mjs`（纯函数，不依赖 Node 内置模块，也不依赖运行环境时区；只被刷新脚本与测试使用，Worker 不执行它）。规则与全年分析脚本 `.research/pcr/scripts/analyze-year.mjs` 保持一致。

1. **输入与过滤**：`{ opusId, content, pubTs(秒), banner? }`；`pubTs >= now - windowDays * 86400` 才进入解析，按 `opusId` 去重。
2. **只输出起止齐全的区间**：识别 `M月D日 HH:mm~HH:mm`（同日）、`M月D日 HH:mm~M月D日 HH:mm`、`M/D`、`YYYY年M月D日`、`YYYY/M/D` 等写法；只有单个日期、没有区间的帖子不进日历。
3. **锚点时间**：起点写成 `维护后 / 更新后 / 维护更新后` 的，从窗口内全部帖子的正文解析维护 / 热更窗口：
   - `维护时间：M月D日 HH:mm~HH:mm`（`待定` 记为无结束时间，不提供结束时间）；
   - `预计于 M月D日 HH:mm~HH:mm`；
   - `M月D日 HH:mm 线上更新公告`、`将于 M月D日 HH:mm 进行一次线上热更新`（热更只有开始时间）。
   - 锚点时刻：当日有维护窗就取**维护结束时间**（`end`）；当日没有维护窗、只有热更窗时才取**热更开始时间**（`start`）。
   - 维护公告把结束时间写成「待定」（`pending`，`end === null`）时按**未解析**处理：不回退到开始时间，也不改用热更窗，对应区间整条丢弃（见下条与 §4.3）。
   - 维护窗口用**窗口内全部帖子**计算，包括随后会被丢弃的误归生日帖和漫画帖（维护公告常在正文里写「生日」等词）。
4. **锚点解析不了不猜**：起点锚点 `anchorStart.resolved === false` 的区间整条丢弃，不输出猜测时间（全年唯一 1 条见 §4.3）。
5. **精度三级**（`precision`）：`exact` 起止都有具体时间；`anchor` 任一端是锚点；`date` 只有日期没有时间，默认 `start 05:00 / end 23:59`（这是推断值）。`precision` 原样透传给前端，不把推断时间冒充精确时间。
6. **年份推断**：未写年份时 `month + 2 <= pubMonth` 判为下一年；结束月日小于开始月日判为跨年。
7. **分类**（宽松关键词，按顺序首个命中）：`生日 → 漫画 → 周边 → 维护 → 扭蛋 → 活动 → 更新 → other`，对应 `birthday / comic / goods / maintenance / gacha / event / update / other`。
   - `comic`（漫画）整帖丢弃，不进日历；
   - `birthday` 走严格规则：标题匹配 `/^(今天是|明天是).*生日/` 且正文含 `生日剧情观看期间` 才保留，否则整帖丢弃。全年据此排除 5 条误归：`1218087087036694566`、`1192142048595017728`、`1191338030758100993`、`1185796275273990169`、`1161697602414051369`。
8. **多区间全部展开**：一篇帖子有 N 个区间就出 N 行；单区间 `id = opusId`，多区间 `id = "${opusId}-${index}"`（`index` 为区间在正文中的顺序），稳定、可复现。
9. **输出字段**：

| 字段 | 说明 |
| --- | --- |
| `id` | `opusId` 或 `${opusId}-${index}`（19 位字符串） |
| `title` | 正文第一行非空文本，去掉 Markdown `#`，截断 80 字 |
| `start_time` / `end_time` | `YYYY-MM-DD HH:mm`，北京时间 |
| `content` | 正文截断到 1500 字（`PCR_CONTENT_LIMIT`） |
| `linkUrl` | `https://www.bilibili.com/opus/{opusId}` |
| `range` | 原文里的区间片段，便于对照 |
| `precision` | `exact` / `anchor` / `date` |
| `category` | `event / gacha / birthday / maintenance / update / goods / other` |
| `source` | 固定 `bilibili-dynamic` |
| `banner` | 可选，封面图，`http://` 统一升级为 `https://` |

10. **排序**：按 `start_time` 升序，相同再按 `id` 升序。
11. **不按标题去重**：全年 61.7% 的帖子标题都是「亲爱的各位骑士君：」，标题不能作为唯一键。

### 3.1 测试与验证

- 单测：`apps/cloudflare-backend/src/__tests__/pcr.test.ts`（`pnpm exec vitest run src/__tests__/pcr.test.ts --coverage.enabled=false`，70 个用例），覆盖时间扫描、维护 / 热更窗口提取、锚点规则（维护窗取结束、热更窗取开始、「更新后」在无热更窗时回退维护窗、`pending` 维护窗视为未解析并丢弃区间）、多区间展开与稳定 id、生日严格规则与 5 条误归排除、90 天窗口、`getPcrResponse` 的 KV 命中 / 过期 / 缺失 / 抛错等，以及 45 天响应窗口（边界、+08:00 解析、进行中 / 未来保留、字段非法丢弃、全出窗返回空、窗口随 now 滑动）。
- 回归：后端 `pnpm test`（429 个用例）、`pnpm type-check`、`pnpm build`（wrangler dry-run）、前端 `pnpm --filter @game-calendar/web-frontend build`。
- 数据核验：对全年 960 帖复跑 `mapPcrPosts` 得到 487 行 / 396 帖，与 §4.2 一致；26 个维护窗里有 2 个 `pending`（`11-19 21:30~?`、`10-21 22:00~?`），411 个锚点全部解析成功（维护词 → 维护窗 329、更新词 → 热更窗 77、更新词 → 维护窗 5），没有区间因为 `pending` 被误解析，也没有区间因此被额外丢弃。

## 4. 90 天窗口与数据统计

### 4.1 窗口

- 抓取 / 输出窗口 `PCR_WINDOW_DAYS = 90`：只保留最近 90 天内发布的帖子；列表翻到窗口外即停。
- 窗口限制的是**帖子发布时间**，不是活动时间：例如 2026-12-30 发布的跨年礼包区间结束于 2027-01-14，仍然保留。
- 接口响应窗口 `PCR_RESPONSE_WINDOW_DAYS = 45`（`src/pcr/index.ts`）：在 Worker 读路径再按 `end_time ≥ now − 45 天` 过滤一次，快照与刷新任务仍保持 90 天不变。

### 4.2 全年样本（48 页 / 960 帖 → 396 帖 / 487 行）

统计口径：对 `.research/pcr/evidence/year/raw/opus-page-*.json` 全部 960 帖跑 `mapPcrPosts(posts, { now: 4102444800, windowDays: 100000 })`（不截窗口），复现脚本 `.tmp/check-parser.mjs`。

| 指标 | 数值 |
| --- | --- |
| 输入帖子 | 960 |
| 保留帖子 | 396 |
| 输出行 | 487 |
| 多区间帖子 | 52（最大 13 段：`1283398077747560453`，2026-12-21 05:00 ~ 2027-01-06 04:59） |
| 扫描到的区间数 | 491 |

帖子级分布（396 帖）：

| precision | 数量 |  | category | 数量 |
| --- | --- | --- | --- | --- |
| `exact` | 269 |  | `event` | 145 |
| `anchor` | 126 |  | `gacha` | 92 |
| `date` | 1 |  | `birthday` | 74 |
|  |  |  | `maintenance` | 31 |
|  |  |  | `update` | 27 |
|  |  |  | `other` | 16 |
|  |  |  | `goods` | 11 |

行级分布（487 行）：`exact 319 / anchor 166 / date 2`；`event 207 / gacha 117 / birthday 74 / maintenance 33 / update 27 / other 16 / goods 13`。

其他：482/487 行带 `banner`；`content` 最短 121 字、最长 1500 字（截断上限）；所有行都有 `end_time`。

### 4.3 487 行与 488 的差：1 条多区间锚点未解析被丢弃

按区间数预期 488 行，实际 487 行，差的 1 条来自帖子 `1212149724289695745`：

- 该帖有 4 个区间，其中 `6/12 更新后~6/16 04:59` 的起点是「更新后」锚点，但 06-12 当天窗口内没有对应的维护 / 热更公告 → `anchorStart.resolved === false` → **按「不猜」原则只丢弃这一个区间**；
- 同帖其余 3 个区间正常保留：`6/12 05:00 ~ 6/17 04:59`、`6/12 05:00 ~ 6/12 10:59`、`6/12 05:00 ~ 6/14 04:59`（起点 05:00 为 `date` 默认值）。
- 全年 960 帖共扫描到 491 个区间，未解析锚点只有这 1 个。

这是有意的保守取舍：宁可少 1 行，也不用猜测的结束时间填充日历。

### 4.4 90 天窗口实测（now = 2026-12-31 00:00 +08:00）

| 指标 | 数值 |
| --- | --- |
| 输出 | 91 帖 / 115 行 |
| 行级 precision | `exact 82 / anchor 33`（无 `date`） |
| 行级 category | `event 42 / birthday 28 / gacha 25 / update 7 / maintenance 6 / other 4 / goods 3` |
| 最早 start_time | 2026-10-02 11:00 |
| 最晚 end_time | 2027-10-17 23:59（跨年长区间） |

抽样：

- `1287418167178559490`（`birthday` / `exact`）：2026-12-30 05:00 ~ 2026-12-31 04:59，「今天是《公主连结Re:Dive》中的角色——雪乃的生日！」。
- `1285655512575115289-0`（`anchor`，原文 `2026/12/30 维护后~2027/1/14 23:59`）：2026-12-30 18:00 ~ 2027-01-14 23:59，起点取自 12-30 维护窗口的结束时间。
- 误归生日帖 `1218087087036694566` 已排除；漫画帖不进日历。

### 4.5 45 天响应窗口实测（now = 2026-12-31 10:36 +08:00）

对生产快照（115 行，`generatedAt 2026-12-31T01:40:00.178Z`）跑 `filterRecentPcrItems`：

| 指标 | 数值 |
| --- | --- |
| 快照行数 | 115 |
| 窗口内保留 | 81 |
| 丢弃 | 34（`gacha 7 / birthday 14 / event 7 / maintenance 3 / update 3`） |
| 保留的最早 `end_time` | 2026-11-19 04:59 |
| 丢弃的最晚 `end_time` | 2026-11-13 23:59 |

丢弃的全部是 45 天前就结束的活动；进行中与未来活动（最晚 `end_time` 2027-10-17 23:59）全部保留。

## 5. 前端适配

- `apps/web-frontend/src/pages/Pcr.tsx`：旧代码按 satroki 字段 `item.startTime / item.endTime` 映射；现在后端直接返回 `start_time / end_time`，`onSuccess` 改为直接取 axios 响应里的 `data.data` 数组，非数组时回退 `[]`。
- `apps/web-frontend/src/components/EventCalendar/CalendarType.d.ts`：`CalendarActivity.id` 与 `CalendarWeekItem.id` 由 `number` 放宽为 `number | string`（opus id 是 19 位数字字符串，超出 JS 安全整数且不能转 number）；`CalendarActivity` 新增可选字段 `precision`、`category`、`source`。
- `apps/web-frontend/src/components/EventCalendar/utils.ts:76`：`calculateEventPosition` 里的颜色映射 `Map<number, string>` 改为 `Map<number | string, string>`，与新的 id 类型对齐。
- 可选二期：按 `precision` 给 `anchor` / `date` 的行展示「约 / 待定」徽标，目前只透传字段、不做视觉区分。

## 6. 不进 iCal / MCP（维持现状）

- `pcr` 已从 iCal 与 MCP 移除，本次不改变：不生成 `ics:v1:pcr`，`/ics/*` 不涉及 pcr，MCP 工具列表也不新增 pcr。
- 原有 `/pcr` JSON API 与前端 `/pcr` 页面保留，只是数据来源换成 KV 快照。
- 本次不新增、不修改 Workers Caching 契约：`/pcr` 继续走 `cache-policy.ts` 的 `pcr: 300`。

## 7. 顺带清理

- `apps/cloudflare-backend/wrangler.toml`：删除已失效的 `VITE_PCR_API = "https://pcr.satroki.tech/api/Manage/GetEvents?s=cn"`。
- `apps/cloudflare-backend/src/router.ts`：删除调试路由 `/todos`（原本只返回 `env.VITE_PCR_API`）。
- 修改 Worker 配置后按约定重新生成 `apps/cloudflare-backend/worker-configuration.d.ts`（`pnpm types`），不手改绑定类型。

## 8. 回退方式

数据源切换只涉及 `/pcr` 一条路由和新增的 KV key，回退成本低：

1. `apps/cloudflare-backend/src/router.ts`：把 `/pcr` 还原为返回 `{ code: 200, data: [] }` 的空壳（或指向其他源）；
2. 停用 `.github/workflows/refresh-pcr.yml`（删除 workflow 或注释掉 `schedule`）；
3. 删除 KV key `pcr:v1:snapshot`（可选，留着也不影响其他路由）；
4. 前端 `Pcr.tsx` 的映射随数据源一起还原；`id: number | string` 的放宽可保留，向后兼容。

不需要动 iCal、MCP、共享缓存策略或其他游戏的路由。

## 9. 风险与待验证

| 风险 | 现状 / 缓解 | 待验证 |
| --- | --- | --- |
| B 站无 SLA，接口结构或风控策略随时可能变 | 解析器只依赖 `opus/feed/space` + `detail` 两个接口；解析失败最多让 `items` 变少或为空，空结果不覆盖旧快照 | 关注 `pcr_refresh_summary` 的 `detailsFailed` 与 `errors` |
| `-352` 限流 | 预热 + 2600ms 节流 + 最多 2 次重试（重新 warmup）；增量复用 `meta.fetched`，常态下几乎不调 detail | **detail 40/40 只是单次 run 的证据**，长期表现未知；建议先过 7 天稳定性门槛：每 2 小时跑一次，连续 7 天成功率 ≥ 95% 再视为稳定 |
| `feed/space` 已被 412 封 | 已弃用，不调用 | — |
| Actions 停跑 / 快照过期 | `generatedAt` 超 7 天响应标 `stale: true` 与 `X-PCR-Stale: true`；旧快照兜底只少新活动，不出错误数据 | 需要外部监控或人工看 `/pcr` 响应头 |
| 1 条多区间锚点未解析被丢弃 | 见 §4.3，有意的保守取舍 | — |
| `date` 精度默认 05:00 / 23:59 是推断值 | 透传 `precision: 'date'`，全年仅 1 帖 | 前端是否展示「约」 |
| 生日误归 | 严格规则全年排除 5 条误归 | 新文案写法若变化需更新规则 |
| 漫画、专栏不进日历 | 漫画整帖丢弃；专栏起止齐全 0/71，列二期 | 二期再评估 |
| 国服公告渠道已迁移过一次（官网 → B 站） | 停更风险真实存在，`stale` 标记可暴露 | 长期观察官方号是否仍更新 |

## 相关

- [[02-Research/ical-feasibility|iCal 订阅可行性分析]]（pcr 已从 iCal 移除）
- [[01-Engineering/caching-strategy|缓存策略]]（`/pcr` 的 `pcr: 300` 与空响应 `no-store`）
- [[01-Engineering/system-overview|系统架构与数据链路]]
- [[01-Engineering/operations-runbook|运行与排障手册]]
- [[00-Home/Home|知识库入口]]