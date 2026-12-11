---
title: 'E03-S2 三类图表'
type: feature
ticket: 'epic-03-multi-character-overview'
created: '2026-12-11'
status: built
baseline_revision: '0d23062'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: []
review_note: '本宿主无可派发的 context-free 评审子 agent（create_agent 只能创建 OrganizerAgent），Quick lens 改为本会话只读自查（inspection only），结论见 ## Review Triage Log'
review_loop_iteration: 0
context:
  - doc/requirements.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-03-multi-character-overview.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** FR-05, INV-5, KR-3.1, KR-3.2, KR-3.3

**Problem:** 统计页现在只有横向条：按月也画成条，看不出走势；副本排行不能按场次看；角色之间只能靠比条长。想把「这几个月在往上走还是往下掉」「哪个本最赚」「谁在拖后腿」三个问题分开回答，缺的是图表形态本身。

**Approach:** 趋势用一条 SVG 折线（自绘，不引图表库），排行榜保持横条但加「净额 / 场次」切换，角色对比独立成区。所有图共用 E03-S1 已建立的那一条口径与区间，不新增任何过滤逻辑。

**决定（2026-12-11，用户拍板）:**
- 系统收支曲线**不做**：`kind='system'` 只由归档解析产生，归档已不可解、聊天补账不产这类明细，曲线恒为空。story 验收第 3 条随之划掉，PRD 风险表记一笔。
- 折线「按角色」用一个下拉选单角色（全部 / 某角色），不做多线叠加。
- 折线上线后删掉现有「按月」横条，同一信息不留两套。

## Boundaries & Constraints

**Always:**
- INV-5：所有图的数据只能来自 `queryStatistics(db, range)`；渲染层不得二次过滤、不得自己再发一条 SQL 或另一个 IPC。
- INV-2：不引入图表库、不引在线字体/图标/CDN；折线用内联 SVG 画。
- 月度折线的每月净额必须等于账本同区间按月合计；角色折线的合计必须等于「全部」。

**Never:**
- 不做导出图片（E05-S1）、不做赛季维度（E03-S3 之外的以后再说项）、不做图表联动/缩放/悬停十字线。
- 不改 `queryRaids` 与账本页筛选语义；不改 E03-S1 的区间切换与下钻行为。
- 不为了画图给 `raids` 加冗余列或预计算表。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| FR-05 | HAPPY_PATH | 3 个月、2 个角色、若干场 | 折线 3 个点；排行榜与角色对比与合计卡同源 | 无错误 |
| FR-05 | SINGLE_MONTH | 区间内只有 1 个月 | 折线退化为 1 个点 + 一条水平参考线，不画成空白 | 无错误 |
| FR-05 | EMPTY_RANGE | 区间内 0 场 | 三块图整体走空态，不出现 NaN 或 0 宽条 | 无错误 |
| INV-5 | NEGATIVE_MONTH | 某月净额为负（补贴大于收入） | 折线跌破 0 轴，轴刻度与负值标签可读 | 无错误 |
| FR-05 | RANK_TOGGLE | 副本排行切到「按场次」 | 条长按场次、数值显示场次，排序随之改变 | 无错误 |

</frozen-after-approval>

## Code Map

- `src/shared/types.ts` 第 487 行 `StatBucket`、第 503 行 `StatisticsData` —— 需要新增两个字段（月度×角色、系统收支），别改 `StatBucket` 的既有含义。
- `src/main/services/ledger-query.ts` 第 324 行 `queryStatistics` —— `scope` 变量已把「口径 + 区间」拼好（第 327 行），新增 SQL 直接复用 `scope` 与 `...time.params`；`byMonth` 用 `substr(r.started_at, 1, 7)` 分组，新查询照抄这个写法，别改成 `strftime`。
- `src/main/ipc/ledger.ts` 第 102 行 `STATS_OVERVIEW` —— 返回体变宽不需要改通道，只改返回类型；`readRange` 不变。
- `src/preload/index.ts` —— `stats.overview(filter?)` 签名不变，`StatisticsData` 自动带出新字段。
- `src/renderer/views/StatisticsView.vue` —— 现有 `byMonth` 横条（`month-panel`，第 306 行起）与 `barWidth()`（第 85 行）；趋势图替换掉按月横条，`.stat-row` / `.clickable` 样式复用。
- `src/renderer/components/` —— 新建图表组件放这里；现有组件均无图表，无历史包袱。
- `tests/character-stats.test.ts`、`tests/statistics-consistency.test.ts` —— `makeDb` / `addCharacter` / `addRaid` 三件套可直接复用。

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/types.ts` -- 加 `byMonthByCharacter: Array<StatBucket & { character: string }>` -- 折线需要月×角色，但口径字段沿用 StatBucket
- [x] `src/main/services/ledger-query.ts` -- 一条新 SQL（月×角色）挂同一 `scope` -- 口径只能有一处
- [x] `src/renderer/components/StatTrendChart.vue` -- 内联 SVG 折线：X 轴月份、Y 轴净额、0 轴高亮；单点/全 0/负值三种退化形态 -- 不引图表库
- [x] `src/renderer/views/StatisticsView.vue` -- 趋势区（含角色下拉）+ 副本排行（净额/场次切换）+ 角色对比，删掉按月横条 -- 图表形态替换按条形
- [x] `tests/statistics-charts.test.ts` -- 月×角色的口径对账（含跨月边界、排除场次、空区间） -- INV-5 的机器证明
- [x] `tests/stat-charts-geometry.test.ts` + `src/renderer/utils/stat-charts.ts` -- 折线几何与排名计算抽成纯函数并单测 -- 让矩阵 5 行都有测试落点

**Acceptance Criteria:**
- FR-05: WHEN 用户切到任意区间，the system shall 让折线每月净额与账本同区间按月合计逐项相等（容差 0.01）。
- FR-05: WHEN 用户把折线切到某个角色，the system shall 只显示该角色每月净额，且各月之和等于该角色在角色对比里的净额。
- FR-05: WHEN 用户把副本排行切到「按场次」，the system shall 按场次重排并显示场次数，条长与榜首同步变化。
- FR-05: WHEN 区间内只有一个月，the system shall 用单点 + 参考线呈现，页面不出现空白图或 NaN。
- INV-5: WHEN 区间内存在被排除场次，the system shall 在折线与两张排行里都不计入它。

## Implementation Notes

- 折线几何（`buildTrendLayout`：单点居中、全 0 退化 `[-1,1]`、只往有数据一侧留 12% 余量、0 轴位置）与排行计算（`rankRows`：净额按绝对值排、条长基准与排序同源）都放在 `src/renderer/utils/stat-charts.ts`，组件只贴坐标。理由：算错不报错，只会安静画歪，必须有单测钉住。
- 月×角色 SQL 用 `substr(r.started_at,1,7)` + `GROUP BY label, c.name`，挂同一个 `scope` 与 `...time.params`；月份清单以 `byMonth` 为准，切角色时缺月补 0，X 轴不缩。
- 图表用 `viewBox` 与像素 1:1（`ResizeObserver` 量容器宽），不用 `preserveAspectRatio` 拉伸，避免线宽被拉粗。

## Plan Change Log

- 2026-12-11（实现期）：原计划只列了 `tests/statistics-charts.test.ts`，但矩阵 5 行里 SINGLE_MONTH / NEGATIVE_MONTH / RANK_TOGGLE 三行落在渲染几何上，数据层测试无法覆盖。追加“抽纯函数 + 几何单测”一项，不改动任何 intent 与口径。

## Review Triage Log

Quick lens 以本会话只读自查执行（无可派发子 agent），先读 AGENTS.md 与 diff、再逐条对冻结意图核对：

| # | 位置 | 发现 | 判定 | 处理 |
|---|------|------|------|------|
| 1 | `StatisticsView.vue` `trendCharacter` | 切换区间后所选角色可能在新结果里不存在，`el-select` 绑着不在选项里的值会显示空白，折线一路贴 0，读起来像「这几个月白干」 | `low`（真实发生，但只在换区间时遇到） | `patch`：`watch(trendCharacters)` 发现值已消失就退回「全部角色」 |
| 2 | `stat-charts.ts` `rankRows` | 净额与场次都相同时顺序取决于输入序 | `false`：`Array.prototype.sort` 稳定，输入序来自 SQL 的 `ORDER BY netTotal DESC`，同一结果集排序确定；且界面只影响并列两行的先后，不产生错误数字 | 不处理 |

- 复核：`patch` 落地后重跑 Verification 三条命令 —— 窄测 14 passed、全量 34 文件 / 288 用例通过、`npm run type-check` 无错。
- 无 `intent_gap` / `bad_plan`，无 loopback；`deferred-work.md` 未新增条目（另记一笔外部复评见下）。
- 遗留：本宿主无法派发 context-free 评审子 agent，本轮评审判定为自查。若需独立 LLM 复评，可对 `baseline_revision: 0d23062` 的 diff 单独跑一次 Quick lens。

## Design Notes

折线自绘的要点（避免实现时自由发挥）：X 轴按 `byMonthByCharacter` 里出现过的月份去重升序，等距排布而不是按日期比例（月份数少、等距更好读）；Y 轴取 `[min(0, 最小负值), max(0, 最大值)]` 并留 10% 余量；全 0 时轴高退化为 `[-1, 1]` 只为画出 0 轴。颜色只用 CSS 变量（`--el-color-success` 正、`--el-color-danger` 负、`--el-text-color-secondary` 网格线），角色多色另给一组 6 色固定调色板循环，不引外链。

排版顺序沿用「先概览后细节」：合计卡 → 趋势 → 副本排行 → 角色对比。副本排行的「净额 / 场次」是同一份 `byDungeon` 的两种排序与两种数值口径，切换只在前端做，不重查。

## Verification

**Commands:**
- `npx vitest run tests/statistics-charts.test.ts tests/statistics-consistency.test.ts` -- 期望：全绿
- `npx vitest run` -- 期望：全量通过，无新增失败
- `npm run type-check` -- 期望：无输出错误

**Manual checks (if no CLI):**
- 打开统计页，分别切本月/上月/全部/自定义：折线点数与月份数一致，切角色后各月之和等于角色对比里的数。
- 造一条净额为负的月份：折线跌破 0 轴，标签为负且不重叠。
