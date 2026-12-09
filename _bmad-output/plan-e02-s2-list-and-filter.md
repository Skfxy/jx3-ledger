---
story: E02-S2
title: 账本列表与筛选
type: feature
created: '2026-12-09'
status: built
baseline_revision: 27a21c65478a4311810fded40d5ac525dc2eabec
route: full
route_source: auto
risk: medium
context:
  - doc/requirements.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-02-raid-ledger.md
---

# E02-S2 · 账本列表与筛选

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** FR-04、CAP-3、KR-1.1

**Problem:** 现在的账本页是"把库里的行全拉出来，前端过滤一遍"。库里有 1000 条就会又慢又卡，而且只有关键词、角色两个筛选，想看"这个月手动记的那几场"根本筛不出来。

**Approach:** 把筛选、排序、分页全部下沉到主进程的一条 SQL 里，前端只拿当前页和筛选结果的合计。列表按 epic 的六列重排，状态主标记沿用来源。

## Boundaries & Constraints

**Always:**
- 分页、排序、筛选都走 SQL；渲染层不做全量过滤
- 排序字段只接受白名单，绝不把用户输入拼进 ORDER BY
- 合计行与逐条相加必须一致（同一份筛选条件下的聚合）
- 空库与"筛选没结果"两套文案分开
- 保留 S1 的多选、合并、拆分、最近改账入口

**Never:**
- 不加 `team_name` 迁移（OQ-10 本轮不定，团队名留到 S5 人工记账一起做）
- 不做列自定义、拖拽排序、按用户保存视图（epic 明确不做）
- 不做虚拟滚动（分页 50 条已够，1000 行目标是首屏快）
- 不动 `importArchive` / `mergeRaids` / `splitRaid` 的任何逻辑

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| AC-1 | 筛来源 | 账本状态 = 手动记账 | 只剩 `source='manual'` 的行，自动记录一条不剩 | 无 |
| AC-2 | 筛月份 + 角色 | 2026-11 + 角色 A | 合计行 = 当前页逐条相加；顶部显示该筛选的**全量**合计 | 无 |
| AC-3 | 已排除行 | 一条 `status='excluded'` | 灰底显示，主标记仍能看出是自动还是手动 | 无 |
| AC-4 | 1000 条 | 造 1000 场 | 首屏 < 300ms，翻页不闪；`total` 与库内条数一致 | 无 |
| AC-5 | 排序 | 点「净额」列 | 服务端重排、页码回到 1；第二次点反向 | 无 |
| AC-6 | 无结果 | 筛选条件不命中任何行 | 显示「没有符合条件的记录」+ 清空筛选按钮，不显示新手引导 | 无 |

</frozen-after-approval>

## Code Map

- `src/main/services/ledger-query.ts`（新）— `queryRaids(db, filter): Promise<RaidPage>`；动态 WHERE + 白名单排序 + LIMIT/OFFSET；同一次调用返回 `{ rows, total, aggregates }`
- `src/shared/types.ts` — `RaidFilter`、`RaidPage`、`RaidAggregates`；`LedgerRowData` 补 `includeInStats`
- `src/shared/ipc-channels.ts` — `LEDGER_QUERY`（替代 `LEDGER_LIST`，旧的保留给托盘/内部）
- `src/main/ipc/ledger.ts` — 注册 `LEDGER_QUERY`，入参校验（页码上限、日期格式、排序白名单）
- `src/preload/index.ts` — `ledger.query(filter)`
- `src/renderer/views/LedgerView.vue` — 六列重排、日期范围、来源筛选、服务端排序与分页、双空态
- `src/renderer/utils/xinfa-icons.ts` — 复用 `schoolOfXinfa` 做「角色分类」（门派色点 + 门派名）
- `tests/ledger-query.test.ts`（新）— 筛选、排序、分页、聚合、注入防护

## Tasks & Acceptance

**Execution:**
- [x] 类型与通道：`RaidFilter` / `RaidPage` / `RaidAggregates` / `LEDGER_QUERY`
- [x] `ledger-query.ts` — SQL 查询层，含排序白名单与参数校验
- [x] IPC + preload 接线
- [x] `LedgerView.vue` — 六列（角色分类 / 角色与日期 / 副本与团队 / 收入 / 支出 / 状态）+ 工具栏 + 分页 + 合计
- [x] 双空态：库空走新手引导，筛选无结果走"清空筛选"
- [x] `tests/ledger-query.test.ts` — 6 条用例覆盖矩阵
- [x] 四项验证 + 1000 条造数计时

**Acceptance Criteria:**
- FR-04: WHEN 用户把账本状态筛成手动记账, the system shall 只返回 `source='manual'` 的场次。
- FR-04: WHEN 用户同时限定月份与角色, the system shall 让合计行等于当前页逐条相加，并在顶部给出同一筛选下的全量合计。
- FR-04: WHEN 一条场次是已排除, the system shall 灰底显示且仍能分辨它的来源。
- FR-04: WHEN 库里有 1000 场, the system shall 在 300ms 内渲染首屏。
- FR-04: WHEN 用户点列头排序, the system shall 由主进程重新排序并把页码归 1。
- FR-04: WHEN 筛选条件命中 0 条, the system shall 显示"没有符合条件的记录"而不是新手引导。

## Implementation Notes

**排序必须过 `datetime()`。** `started_at` 里同时存在 `2026-12-07T20:43:37+08:00` 和兜底的 `...Z` 两种写法，直接按字符串排会把时区不同的行排错位。`ORDER BY datetime(r.started_at)` 让 SQLite 先归一到 UTC。排序永远追加 `r.id DESC`，同值行顺序稳定，翻页不会出现重复或漏行。

**下拉候选跟着查询一起回来。** 角色、副本两个筛选的下拉需要"库里出现过的全部值"，但那是另一次查询。放在 `RaidPage.facets` 里一次带回，省一次 IPC；`facets` 不受当前筛选影响，否则选完角色，副本下拉就只剩这一场的副本了。

**合计标签放在「角色与日期」列。** `summary-method` 的第一列是 36px 宽的复选框列，四个字塞进去会竖排。标签挪到可见文本列，金额仍落在收入/支出/净额三列。

**布局修了一处会「吃掉」分页器的老问题。** `el-main` 的 `.main` 原来是普通块级容器，`PageShell` 的 `.page` 靠 `height: 100%` 撑高度——父级高度不确定时这条失效，页面按内容自然撑开。S2 加了分页器之后总高刚好超出可视区，实测 `.pager` 落在 `viewport=808` 之下（top 810）。改成 `.main` 列向 flex + `.page` 用 `flex: 1; min-height: 0`，`.page-body` 补 `overflow-y: auto`（长页面在卡片内滚，不溢出卡片）。改完 `.page` bottom 从 842 收到 792。

**「角色分类」现在的真实表现。** 列按门派显示，但 `characters.school` 到现在还是空的（S6 才做心法推断），所以真实数据上这一列会全是「未识别」。示例数据有心法值，截图里能看到藏剑 / 七秀 / 长歌。这是已知的、S6 会补上的空档，不是 bug。

## Design Notes

**为什么不让渲染层过滤。** 库里有 1000 条时，全量拉过来再 `filter` 等于每次改筛选都重排 1000 个对象；而且 `total` 和合计都得在前端重算一遍，和 `getLedgerSummary` 的口径容易分叉。下沉到 SQL 之后，"这一屏看到什么"和"总共多少"来自同一句 WHERE。

**「角色分类」用什么。** PRD 里这个词没有数据来源，但门派是现成的：心法 → 门派映射已经在 `xinfa-icons.ts` 里维护着（S6 之前 `characters.school` 一直是空的，渲染层本来就在用这个反查）。所以这一列做成"门派色点 + 门派简称"，不新增字段。

**「团队」本轮不做。** `raids` 没有 `team_name`，队友也没有 `characters` 行。硬加一列空白会让列表看着像缺东西，所以这一列本轮只显示副本 + 难度，团队名等 S5 人工记账有输入场景时再一起引入（OQ-10）。

**合计行算哪一页。** epic 验收要求"合计行与逐条相加一致"。分页之后"逐条"只能是当前页，所以表格底部合计按当前页算，顶部四个指标卡显示**筛选结果的全量**合计——两个数字都要有，但要明确各自算的是什么，否则用户会以为对不上。

## Verification

**Commands（2026-12-09 实测）：**
- `npm run type-check` — 0 error
- `npm run lint` — 0 warning
- `npm test` — **148 passed / 19 files**（S1 基线 139 + `ledger-query` 新增 9）
- `npm run build` — built in 17.6s

**1000 条压测（一次性脚本，跑完即删，不进 CI）：**

| 场景 | 耗时 |
|------|------|
| 首页（无筛选 · 50 条） | 2.8 ms |
| 默认倒序 | 2.5 ms |
| 按来源筛 manual | 1.7 ms |
| 按月份筛 | 2.1 ms |
| 按净额排序 | 2.5 ms |
| 深翻页（第 20 页） | 3.7 ms |

预算 300ms，最慢 3.7ms。渲染层只拿 50 行，表格与分页切换无重排长表。

**新增用例（`tests/ledger-query.test.ts`，9 条）：** 无条件下聚合与 facets、按来源筛后自动记录一条不剩、时间范围外的行不进合计、`included/excluded` 互斥、关键词命中副本名、第二页行序与全量合计、净额升序、非法排序字段与越界分页回退默认、空库返回空页。

**渲染层冒烟：** 无头 Edge + CDP 走「配置向导 → 账本 → 看示例数据」，六列与合计行渲染正常，截图 `release/screenshots/ledger-mock.png`；顺带截设置页确认布局改动没影响其他页面。

**未覆盖：** 真实库上的筛选点击、排序切换与翻页（本机无游戏环境、无真实账本），等真机复测。

