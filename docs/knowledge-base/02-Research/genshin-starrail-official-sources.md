---
title: 原神 / 星穹铁道官方活动数据源调研
tags:
  - research
  - genshin
  - starrail
  - mihoyo
  - ical
created: 2026-12-08
updated: 2026-12-16
---

# 原神 / 星穹铁道官方活动数据源调研

> 调研时间：2026-12-08。下列接口均在本机实测，返回 `200`/`retcode:0` 且有真实数据。
> 结论：**没有发现一个全新的、独立的“官方活动 API”**；但现有公告 API 里存在仓库尚未使用的活动类型，另外还有一整套官网 CMS 接口和米游社官方帖接口可以作为补充。

## 0. 仓库现状

两个游戏的 JSON / iCal 都只取了公告列表里的**一个类型**：

| 位置 | 当前逻辑 |
| --- | --- |
| `apps/cloudflare-backend/src/router.ts:43-47` | 原神调用 `getGenshinCalendarPayload`，取 `type_id === 1`，并用公告正文校准时间 |
| `apps/cloudflare-backend/src/router.ts:55-56` | 星铁只取 `type_id === 4` |
| `apps/cloudflare-backend/src/genshin/announcement.ts:270-322` | 原神列表 A 和正文 B 并发请求，B 失败时回退 A |
| `apps/cloudflare-backend/src/ical/index.ts:58-62` | 原神复用 `getGenshinCalendarPayload`，星铁读取 `type_id === 4` |

实测原神公告接口现在返回 **3 组**类型，星铁只返回 1 组。原神的 `type_id=26`（千星奇域）和 `type_id=2`（游戏公告）里都含有带起止时间的活动条目，当前会被直接丢掉。

## 1. 公告 API（getAnnList / getAnnContent）

### 1.1 getAnnList：类型分布

```text
原神
https://hk4e-api.mihoyo.com/common/hk4e_cn/announcement/api/getAnnList
  ?game=hk4e&game_biz=hk4e_cn&lang=zh-cn&bundle_id=hk4e_cn
  &platform=pc&region=cn_gf01&level=55&uid=100000000

星铁
https://hkrpg-api-static.mihoyo.com/common/hkrpg_cn/announcement/api/getAnnList
  ?game=hkrpg&game_biz=hkrpg_cn&lang=zh-cn&bundle_id=hkrpg_cn
  &platform=pc&region=prod_gf_cn&level=30&uid=11111111
```

2026-12-08 实测：

| 游戏 | type_id | type_label | 条数 | 说明 |
| --- | --- | --- | --- | --- |
| 原神 | 2 | 游戏公告 | 12 | 版本更新、网页活动、社区活动、签到、FAQ、防沉迷 |
| 原神 | 1 | 活动公告 | 15 | 游戏内活动 + 祈愿 |
| 原神 | **26** | **千星奇域** | **6** | 千星奇域赛季 / 装扮 / 游赏活动 |
| 星铁 | 4 | 公告 | 13 | 版本说明、活动、跃迁、问卷、长期公告混在一起 |

星铁没有第二组类型；`type_id` 查询参数对原神也无效（传 `type_id=1` 或 `26` 仍返回 3 组），必须在客户端合并。

### 1.2 原神新增的 type_id=26

这组是“千星奇域”模式的活动公告，带正常的 `start_time` / `end_time`，例如：

| ann_id | 标题 | start_time | end_time |
| --- | --- | --- | --- |
| 21992 | 「游赏耀星·漫兴」参与获得缤纷惊喜礼盒代币「奇丽凝晶」 | 2026-11-28 12:00:00 | 2026-12-14 03:59:59 |
| 21993 | 「覆音赛季」赛季开启公告说明 | 2026-11-02 12:00:00 | 2026-12-16 07:00:00 |
| 21991 | 「绮衣珍赏·赫炽」参与获得自选奇偶装扮套装「奇珍缀趣」 | 2026-11-02 12:00:00 | 2026-12-16 07:00:00 |

6 条里只有「千星奇域声明」是 2035 年占位时间，其余 5 条可直接进日历。

### 1.3 type_id=2 里的活动条目

“游戏公告”并非全是版本说明，里面混有活动/网页活动，`tag_label` 为“活动”：

| ann_id | 标题 | start_time | end_time |
| --- | --- | --- | --- |
| 22062 | 原神·提瓦特纪念站开启 | 2026-12-04 20:30:00 | 2027-01-14 23:59:59 |
| 22070 | 「长夜」网页活动开启 | 2026-12-04 12:00:00 | 2026-12-15 23:59:59 |
| 22068 | 米游社原神区「每日签到」有奖活动 | 2026-12-01 12:00:01 | 2027-01-01 12:00:00 |

如果目标是“尽量全的活动日历”，需要按 `tag_label === '活动'` 过滤后再合并，不能整组丢弃。

### 1.4 getAnnContent：一次拿全部正文

```text
https://hk4e-api.mihoyo.com/common/hk4e_cn/announcement/api/getAnnContent
  ?game=hk4e&game_biz=hk4e_cn&lang=zh-cn&bundle_id=hk4e_cn
  &platform=pc&region=cn_gf01&level=55&uid=100000000
```

星铁同构（`hkrpg_cn` + `prod_gf_cn`）。**不传 `ann_id` 时会一次返回当前列表里全部公告的 `content`**：原神 33 条、星铁 13 条，`content` 是完整 HTML，不是截断摘要。

用途：`getAnnList` 的 `start_time` / `end_time` 是**公告展示期**，不等于活动时间；正文里的 `<t class="t_lc">2026/12/07 04:00</t>` 才是精确时间。例如「地脉移涌」：

```text
列表：2026-12-05 12:00:00 ~ 2026-12-14 03:59:59
正文：2026/12/07 04:00    ~ 2026/12/14 03:59
```

星铁同样：`ann_id=1451`「奇库寻遗」正文里是 `4.7版本更新后 - 2026/12/23 03:59:00`，列表给的是 `2026-11-09 13:30 ~ 2026-12-23 03:59`。

## 2. 官网 content_v2 CMS（新发现）

官网新闻/活动位不是公告 API，而是一套公开的内容 CMS：

```text
https://act-api-takumi-static.mihoyo.com/content_v2_user/app/<appKey>/getContentList
  ?iAppId=<appId>&iChanId=<channel>&iPageSize=100&iPage=1&sLangKey=zh-cn
```

参数来自官网 JS 里的公开常量，无需登录/签名：

| 游戏 | appKey | iAppId | 频道 |
| --- | --- | --- | --- |
| 原神 | `16471662a82d418a` | 43 | 710/711 首屏滑块、**716 EVENT**、717/719/720/723 新闻、721 公告、722 旧活动 |
| 星铁 | `1963de8dc19e461c` | 238 | 255 NEWS_ALL、256 NEWS、257 NOTICE、**258 ACTIVITY**、259 世界、260 新闻横幅、261 页签 |

实测数据量（`iPageSize=100` 可取全量）：

| 游戏 | 频道 | iTotal | 内容 |
| --- | --- | --- | --- |
| 原神 | 716 | 457 | 官网横幅位：网页活动、PV、角色预告混排 |
| 原神 | 717/719/723 | ≈4830 | 官网新闻流，`dtEndTime` 大量是 2036 占位 |
| 原神 | 722 | 15 | 2020–2022 的旧活动，已停更 |
| 星铁 | **258** | **60** | 官方“活动”帖：音乐活动、版本激励计划、生日会等 |
| 星铁 | 257 | 457 | 公告/跃迁说明 |

星铁 258 的字段结构：

```json
{
  "iInfoId": 167327,
  "sTitle": "听歌领80星琼！歌曲「无中生有」音乐活动正式上线",
  "sContent": "<p>...▌活动时间</p><p>2026/11/12 12:00 - 2026/11/29 23:59</p>...",
  "dtStartTime": "2026-11-12 13:00:00",
  "dtEndTime": "2036-11-12 12:30:00",
  "dtCreateTime": "2026-11-12 11:08:10"
}
```

**关键坑**：258 的 60 条里，`dtEndTime` **全部**是 2035/2036 的十年占位；真实结束时间只写在 `sContent` 的“活动时间”段落里。原神 716 同理。因此这个源不能直接拿 `dtEndTime` 当日历结束时间，必须解析正文或人工标注。

页面入口：

- 原神官网新闻：<https://ys.mihoyo.com/main/news>
- 星铁官网新闻：<https://sr.mihoyo.com/main/news>

## 3. 米游社官方帖（api-takumi）

```text
https://api-takumi.mihoyo.com/post/wapi/getNewsList?gids=<2|6>&page_size=20&type=<1|2|3>
```

- `gids=2` 原神，`gids=6` 星铁。
- `type=1` 公告、`type=2` 活动（绘画征集、转发抽奖等）、`type=3` 资讯；`type=4` 为空。
- 返回 `post.post_id`、`post.subject`、`post.created_at` 等，**没有活动起止时间**，只能当“官方发了新活动帖”的发现信号，不能直接生成日历事件。

## 4. 没找到 / 不可用的方向

| 方向 | 结果 |
| --- | --- |
| 官方“活动日历”H5 / API（`act.mihoyo.com/ys/event/*calendar*`、`api-takumi.mihoyo.com/event/calendar/*`） | 实测全部 404；米游社 SPA 里也没有“活动日历”路由 |
| 用 `type_id` 参数让 getAnnList 只返回某组 | 参数被忽略，始终返回全部 3 组 |
| 原神是否有类似星铁 258 的纯活动频道 | 没有；716 是横幅位（混 PV/预告），722 是 2020–2022 旧活动 |
| 国际服 `hk4e-api-os` / `hkrpg-api-os` | 本机请求 504/超时，未完成验证；结构与国服应一致，但未实测 |

## 5. 接入建议（按收益排序）

1. **原神合并 type 1 + 26**：改动最小，直接补回 6 条千星奇域公告，其中 5 条时间可用。
2. **原神 type 2 按 `tag_label === '活动'` 过滤**：补回网页活动/签到，但要注意 2035+ 占位时间。
3. **用 getAnnContent 校准时间**：公告列表时间偏“公告有效期”，正文 `<t class="t_lc">` 才是活动时间；顺带能拿到 banner 和详情链接。
4. **星铁 258 作为“官方网页活动”补充**：需要解析正文“活动时间”，并过滤 2036 占位；适合单独标注来源，避免与游戏内活动混淆。
5. **统一过滤 `end_time >= 2035` 的占位条目**，否则日历会出现横跨十年的长条。

## 6. 复现命令

```powershell
# 公告类型分布
curl.exe -s "https://hk4e-api.mihoyo.com/common/hk4e_cn/announcement/api/getAnnList?game=hk4e&game_biz=hk4e_cn&lang=zh-cn&bundle_id=hk4e_cn&platform=pc&region=cn_gf01&level=55&uid=100000000"

# 全部公告正文
curl.exe -s "https://hk4e-api.mihoyo.com/common/hk4e_cn/announcement/api/getAnnContent?game=hk4e&game_biz=hk4e_cn&lang=zh-cn&bundle_id=hk4e_cn&platform=pc&region=cn_gf01&level=55&uid=100000000"

# 星铁官网活动频道 258
curl.exe -s "https://act-api-takumi-static.mihoyo.com/content_v2_user/app/1963de8dc19e461c/getContentList?iAppId=238&iChanId=258&iPageSize=100&iPage=1&sLangKey=zh-cn"
```

## 7. 选型结论（arena 对比，2026-12-08）

对比口径：R1 请求数、R2 数据完整度、R3 Cloudflare Worker 友好度、R4 落地成本/风险。体积为本机实测原始字节（未 gzip），解析耗时为 Node 22 `JSON.parse` 中位数。

| 方案 | R1 | R2 | R3 | R4 | 每轮请求 | 原始体积 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A only（原神合并 1+2+26；星铁 type 4） | 5 | 3 | 5 | 3 | 2 | ~47 KB | 最省，但时间不准、星铁缺网页活动 |
| **A + B（两游戏）** | **4** | **4** | **4** | **4** | **4** | **~425 KB** | **主链路推荐** |
| 星铁额外 + C(258) | 3 | 4 | 3 | 3 | 5 | ~833 KB | 可选增强，低频缓存 |
| A + B + C 全量（含原神 716/717） | 2 | 4 | 2 | 2 | 6+ | >1 MB | 否决，原神官网频道噪声大 |
| C only（星铁 258） | 3 | 2 | 2 | 1 | 1 | ~409 KB | 否决，漏游戏内活动 |
| D 米游社官方帖 | 2 | 1 | 3 | 2 | 2 | ~218 KB | 否决，无起止时间 |

### 7.1 主链路：两游戏 A + B

- **原神**：`getAnnList` 合并 `type 1 + 2 + 26`。现状只有 15 条，合并后去重 26 条（type 2 仅保留 `tag_label === '活动'` 的 6 条，type 26 保留 5 条有效条目）。
- **星铁**：`getAnnList` 取 `type 4`（13 条，其中 `end_time < 2035` 的 8 条）。
- **B 的作用**：`getAnnContent` 一次返回全部正文，用正文时间校准列表的“公告展示期”。原神 33 条正文中 13 条可解析出两个绝对日期；星铁 13 条中 3 条，另有“版本更新后 - 日期”型可配合列表起点。
- **成本**：原神 2 请求 / 238,427 B，星铁 2 请求 / 196,229 B，合计 4 请求 / 434,656 B；解析约 1.53 ms。

### 7.2 可选增强：星铁 258

- 60 条全部 `dtEndTime >= 2035`，其中 22 条正文含“活动时间”，仅 17 条能解析出两个日期；2026-12-08 当天可解析活动活跃数为 0。
- 接入成本 +1 请求 / +418,337 B；建议 24h 缓存，只在正文“活动时间”段落裁剪后入 KV，并标记 `source=web`。

### 7.3 实现注意

1. `getAnnContent` 的正文是实体转义形式：`&lt;t class="t_lc"&gt;...&lt;/t&gt;`，正则要匹配转义文本或先做实体解码。
2. 统一过滤 `end_time >= 2035` 的占位条目，避免 iCal 出现跨十年长条。
3. 只接受“恰好两个日期且 start < end”的解析结果，否则回退列表时间。
4. UID 继续用 `ann_id`，不要用时间戳；原神合并后按 `ann_id` 去重。
5. 预算告警：每游戏 >2 请求或 >500 KB 时记录日志；B/C 失败时回退 A-only。

### 7.4 CF Worker 出网实测（2026-12-08）

方法：用 Globalping 从 HK / SG / JP / US 的独立节点发 HTTPS 请求，近似 Cloudflare 各 colo 的出网路径；每个组合 1–3 次。**这不是 Worker 本身，但能反映源站在各区域的可达性。**

DNS 归属：

| 域名 | CNAME | 类型 |
| --- | --- | --- |
| `hk4e-api.mihoyo.com` | `aliyunddos1006.com` | 阿里云动态高防 |
| `hkrpg-api-static.mihoyo.com` | `w.kunluncan.com` | 静态 CDN |
| `act-api-takumi-static.mihoyo.com` | `w.kunluncan.com` | 静态 CDN |
| `api-takumi.mihoyo.com` | `aliyunddos1006.com` | 阿里云动态高防 |
| `hk4e-api-static.mihoyo.com` | `w.alikunlun.com` | 静态 CDN（备用域名） |

总耗时（ms，含 TLS；`fail` 为 15s 超时）：

| 源 | HK | SG | JP | US | 失败 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 星铁 `hkrpg-api-static` | 556 | 1092 | 1052 | 824–1360（一次 7471） | 0/7 |
| 原神 `hk4e-api` | 1411 | 2169 | 549 | 2847 | 0/4 |
| 原神 `hk4e-api-static` | 2794–3606 | 1143–1956 | 1469–2258 | 3655–4564 | 0/8 |
| 星铁 `act-api-takumi-static`（258） | 364（2/3 失败） | 1672 | 359 | 3/3 失败 | 5/6 |
| 米游社 `api-takumi` | 334 | 1671 | 1518 | 1842 | 0/4 |

结论：

1. **星铁 `hkrpg-api-static` 最稳最快**：0 失败，常规 0.5–1.1s，只有一次 7.5s 长尾。
2. **原神 `hk4e-api` 稳定但偏慢**：0 失败，1.4–2.8s，TLS 握手占比较大。
3. **不要把原神切到 `hk4e-api-static`**：边缘 TLS 只要 14–29ms，但 TTFB 1.1–4.3s，总耗时反而高于动态域名。
4. **`act-api-takumi-static` 不能进主链路**：US 3/3 失败、HK 2/3 失败，仅适合 24h 缓存的可选增强。
5. **`api-takumi` 稳定但没有起止时间**，只能做发现信号。

因此 A+B 的两台主机（`hkrpg-api-static` + `hk4e-api`）是实测中最稳的组合；建议 list 与 content 并发请求，超时从 8s 放宽到 10s 并加一次重试，失败时回退 KV 旧快照。

### 7.5 ZZZ（绝区零）是否适用 A+B

适用，同一套米哈游公告 schema，但 ZZZ 多一个 `pic_list`，A 不能省。

- A：`https://announcement-api.mihoyo.com/common/nap_cn/announcement/api/getAnnList?game=nap&...`
  - `data.list`：type 3 游戏公告 21 条，type 4 活动公告当前 0 条。
  - `data.pic_list`：「丽都资讯」卡片，`pic_type=2` 共 4 条。
- B：同主机 `/getAnnContent`，不传 `ann_id` 返回 21 条正文，字段仍是 `ann_id,title,subtitle,banner,content,lang,remind_text`。
- **B 不含 `pic_list`**：A 的 25 条（21 文本 + 4 卡片）里只有 21 条能在 B 找到，所以 A 仍是必需的。

时间偏差示例（2026-12-09 实测）：

| ann_id | 活动 | A 时间 | B 正文 | 偏差 |
| --- | --- | --- | --- | --- |
| 1363 | 畅所欲言茶话会 | 12-07 12:00 ~ 01-04 03:59 | 12/09 10:00 ~ 01/04 03:59 | A 早 2 天 |
| 1361 | 特别访客 | 12-01 16:00 ~ 02-24 05:59 | 3.4 版本更新后 ~ 02/24 05:59 | A 早于版本更新 |

ZZZ 正文解析的额外坑：

1. 时间标签是 `【活动时间】`、`活动时间：`，不是原神的 `〓活动时间〓`。
2. 版本更新公告里会嵌套多个「活动时间」（如 1374 同时含版本活动和累计登录），不能取第一个匹配，要按标题/子活动定位。
3. 常见相对时间 `3.4版本更新后`，需要用 type 3 的版本更新公告 `start_time` 作锚点。
4. A 已有 `has_content` 字段，可只对 `has_content=true` 的条目解析 B。

主机 `announcement-api.mihoyo.com` 与 `hkrpg-api-static` 同属 `w.kunluncan.com` CDN；B 约 161 KB，适合并发 + 缓存 + 回退。

### 7.6 是否加 B 的裁决（arena 复评，2026-12-09）

复评规则：三个候选与评审全部使用官方 DeepSeek flash（`deepseek-flash`；工具不接受 `deepseek-v4-flash` 这个 slug），不混用其他厂商。共享事实为 2026-12-09 重新抓取。

**总：分阶段 YES；只做原神仍算 YES，三游戏同批上线则 NO。B 只做时间校准层，不做事件发现。**

| 游戏 | 当前结论 | 依据 | 开启门槛 |
| --- | --- | --- | --- |
| 原神 | **YES（立即）** | 12/33 能解析出显式绝对区间，11 条 A 早于 B，中位数 -3 天；3364 早 2 天、21980/81/82 早 5 天 | 按**线上实际发布的 type 1 子集**逐条 diff：净修正 ≥4、误改 0；全量 12/33 只作参考 |
| 星铁 | **NO（当前）；条件 YES** | 严格双绝对日期仅 1/13，且 1474 是版本级、不能当活动开始；真实收益是 1451/1455 的「4.7版本更新后 ~ 日期」+ 1474 锚点；1455 的 A 早约 12 天 | 1474 锚点稳定，且 1451、1455 合计 ≥2 条净修正、0 误改 |
| ZZZ | **NO（当前）；条件 YES** | 严格双绝对日期 5/25，但只有 1363 是干净单活动区间（早 2 天）；1361/1367/1358 是相对时间；1374 有约 17 个「活动时间」子段；B 不含 4 条 `pic_list` 卡片 | 锚点 + 唯一可定位段落，≥3 条净修正，1374 零误判，4 张卡片仍由 A 提供 |

成本与回退：

- 只开原神：+1 请求 / +209 KB / B 解析 0.39 ms；三游戏全开也仅 6 请求 / 约 623 KB / B 解析约 1.0 ms，仍在 CF Free 50 子请求 / 10 ms CPU 内。
- A、B 同主机，不新增 DNS/TLS 失败域；用 `Promise.allSettled`，B 失败只回退 A 时间，接口仍可用。
- 守卫用 `±14 天` 偏差，而不是 `A.start <= B.start` 硬包含：星铁 1455 的 A 比 B 早 12 天，硬包含会误杀核心用例。
- 记录 `parsed / overridden / rejected / b_failed` 覆盖率；连续两次解析接受率 <80% 或 B 超时率 >5% 时，按 ZZZ → 星铁 → 原神 顺序关闭 B。

### 7.7 原神 B 实现记录（2026-12-09）

- 新增 `apps/cloudflare-backend/src/genshin/announcement.ts`：A/B 并发抓取，B 失败回退 A；解析 `〓活动时间〓` / `祈愿时间` 等标签，只接受恰好两个绝对日期；±14 天守卫，歧义正文直接拒绝。
- 接入 `apps/cloudflare-backend/src/ical/index.ts` 的 `genshin` 分支；公开 `/genshin` JSON API 保持原样，避免改变现有响应契约。
- 线上 dry-run：`type 1` 共 15 条，6 条被校准（3364、21980–21983、21892），9 条回退 A；质量门「净修正 ≥4」通过。
- 验证：`vitest run src/__tests__/genshin.test.ts`、`pnpm test`、`pnpm run type-check`、`pnpm build` 均通过。
