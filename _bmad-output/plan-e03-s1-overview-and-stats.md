---
title: 'E03-S1 总览页与统计口径'
type: feature
ticket: 'E03-S1'
created: '2026-12-11'
status: built
baseline_revision: 'c493420'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: quick
review_source: pinned
lenses_ran: []
review_loop_iteration: 1
context:
  - doc/requirements.md
  - doc/architecture.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-03-multi-character-overview.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** FR-05, INV-5, KR-3.1, KR-3.2

**Problem:** 统计页现在只能看「全部历史」，没有时间区间，也没有下钻：想看「这个月赚了多少」只能自己去账本页筛，两个页面的数字还可能不是一回事。E03-S1 要的正是这两件：一个可选的区间，以及从数字点回明细的能力。

**Approach:** 统计查询接受与账本同一个区间条件（`from`/`to`），页面顶部加「本月 / 上月 / 全部 / 自定义」切换；合计卡与角色条点击后带同一区间跳到账本列表，并锁定「计入统计」口径，保证两边逐项相等。

**决定（2026-12-11，用户选 A）:** 统计页打开时默认区间为**本月**（自然月，含今天）；「全部」保留为显式选项，切换不丢功能。

## Boundaries & Constraints

**Always:**
- INV-5：同一口径只存在一处。统计与账本必须共用 `include_in_stats = 1 AND status != 'excluded'` 与同一段时间比较表达式。
- 区间上下界走参数化 SQL，渲染层传入的时间字符串必须校验后才进查询。
- 空区间返回全零并把 `firstAt/lastAt` 置空，不抛异常。

**Never:**
- 不做导出（E05-S1）、不做透视图、不做赛季维度（E03-S2/S3 的范围）。
- 不改 `queryRaids` 的既有筛选语义，也不在渲染层二次过滤数字。
- 不引入图表库或任何在线 CDN。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| FR-05 | HAPPY_PATH | 区间=本月，库内有本月与上月各若干场 | 合计卡只含本月；与账本列表同区间 + 计入统计的合计逐项相等 | 无错误 |
| FR-05 | EMPTY_RANGE | 区间内 0 场 | 合计卡全 0、`firstAt/lastAt` 为空、三组分组为空、显示空态 | 不出现 NaN / 空白错误页 |
| FR-05 | BOUNDARY | 场次开始时间正好等于区间上界当日 23:59:59 | 该场被计入 | 无错误 |
| INV-5 | EXCLUDED_RAID | 区间内有一场 `status='excluded'` | 统计不含它；账本页在「计入统计」筛选下也不含它 | 无错误 |
| FR-05 | CUSTOM_RANGE | 自定义 2026-11-01 至 2026-11-30 | 三组分组与合计同步按区间重算 | 起止颠倒时不发起查询并提示 |

</frozen-after-approval>

## Code Map

- `src/shared/types.ts` — `RaidFilter` 已有 `from`/`to`（ISO 字符串）；`StatisticsData` 是统计返回体，新增加参数不需要改结构。
- `src/main/services/ledger-query.ts` — `buildWhere()` 第 44 行起负责账本 WHERE（`datetime(r.started_at) >= datetime(?)`）；`COUNTED_RAID_SQL` 第 256 行是唯一口径；`queryStatistics()` 第 305 行起四条独立 SQL，全部要挂同一区间条件。
- `src/main/ipc/ledger.ts` — `IPC.STATS_OVERVIEW` 处理器第 110 行起目前不收参数，需要接收并清洗区间。
- `src/preload/index.ts` — 第 115 行 `stats.overview()` 无参；`src/preload/index.d.ts` 同步签名。
- `src/renderer/views/StatisticsView.vue` — 现有卡与横条；第 59 行 `load()` 调 `stats.overview()`；第 53 行 `rangeText()` 复用为区间说明。
- `src/renderer/views/LedgerView.vue` — 第 72 行 `applyRouteCharacter()` 已支持 `?character=`；`buildFilter()` 第 148 行已拼 `from`/`to`/`stats`，下钻只需让路由参数喂进 `filter`。
- `tests/character-stats.test.ts` — 第 145 行 `queryStatistics` 用例与 `makeDb/addRaid` 造数脚手架，直接扩展。
- `tests/ledger-query.test.ts` — 账本筛选与聚合断言，用来做两边一致性对账。

## Tasks & Acceptance

**Execution:**
- [x] `src/main/services/ledger-query.ts` -- 抽出 `timeWhere(filter)` 供 `buildWhere` 与统计共用；`queryStatistics(db, filter?)` 四条 SQL 拼接区间 -- 口径只能有一份
- [x] `src/main/ipc/ledger.ts` -- `STATS_OVERVIEW` 接收 `{from,to}`，非法值退化为全区间 -- 渲染层输入不可信
- [x] `src/preload/index.ts` + `src/preload/index.d.ts` -- `stats.overview(filter?)` -- 通道透传
- [x] `src/renderer/views/StatisticsView.vue` -- 区间切换（本月/上月/全部/自定义）+ 空态文案 + 合计卡与角色条可点下钻 -- S1 的界面部分
- [x] `src/renderer/views/LedgerView.vue` -- 路由参数读取扩到 `character`/`from`/`to`/`stats`，落地即填筛选 -- 下钻落地
- [x] `tests/character-stats.test.ts` -- 补区间用例（含边界、空区间、排除场次） -- AC 覆盖
- [x] `tests/statistics-consistency.test.ts` -- 随机造数下比对 `queryStatistics(range)` 与 `queryRaids(range, stats=included).aggregates` -- INV-5 的机器证明

**Acceptance Criteria:**
- FR-05: WHEN 用户切到「本月」，the system shall 让合计卡四项与账本列表「本月 + 计入统计」的合计逐项相等。
- FR-05: WHEN 用户点任一角色条，the system shall 跳到账本列表并只显示该角色该区间的场次，且筛选条上可见、可一键清除。
- FR-05: WHEN 区间内无场次，the system shall 显示空态文案，页面不出现 NaN 或报错。
- FR-05: WHEN 用户选择自定义区间且起止颠倒，the system shall 不发起查询并提示原因。
- INV-5: WHEN 区间内存在被排除的场次，the system shall 在统计中不计入，且账本同口径下也不计入。

## Implementation Notes

## Plan Change Log

## Review Triage Log

`lenses_ran: []` —— 本宿主没有可用的 context-free 评审子 agent（`create_agent` 只能派发 OrganizerAgent，不是评审通道），因此 Quick lens 由主会话以「只读、不改代码、不跑质量门」的同一标准自行执行，评审结论如实记录在下方；没有把子 agent 的产出伪造成已运行。

| # | 位置 | 问题 | 判定 | 处理 |
|---|------|------|------|------|
| 1 | `src/main/services/ledger-query.ts` `buildWhere()` | `stats: 'included'` 只判 `r.status != 'excluded'`，没带 `include_in_stats = 1`。统计侧用的是两句，账本侧只用一句——INV-5 要求「口径只存在一处」，这里存在两处 | `medium` | **patch（已修）**：`buildWhere` 改为复用 `COUNTED_RAID_SQL`（常量上移到文件头部，全文件唯一一处定义）。现状两个字段同进同退，所以用户今天看不出差异；但只要哪天「5 人本改成计入统计」只翻 `include_in_stats`，统计页与账本合计就会静默差几场，且两边都不报错 |
| 2 | `src/renderer/views/StatisticsView.vue` `applyCustomRange()` | 先 `customRange.value = value` 再校验起止，颠倒的区间已经落进状态：`range` computed 变成 `from > to`，此后点合计卡下钻会把这段坏区间带进账本 URL（账本 0 行），而统计页显示的还是上一次的数字；期间任何一次 `ledger.onChanged` 还会用坏区间重查，被 `readRange` 退化成「全区间」，界面 chip 写着「自定义」却给出全历史数字 | `medium` | **patch（已修）**：先校验、后落地；颠倒时提示并把 `customRange` 换一个新数组引用退回上一次有效值，日期控件随之回显 |
| 3 | `StatisticsView.vue` `pickRange('custom')` | 切到「自定义」但还没选日期时，不发查询，合计仍是上一个区间的数字，chip 与数字不对应 | `low` | **reject**：卡片下的 hint 显示的是数据真实起止（`rangeText()`），用户能看出这是哪段时间；这是选日期前的瞬时态，选完立刻重查。改成清空反而会让用户以为数据丢了 |
| 4 | `StatisticsView.vue` 合计卡与角色条 | 只绑了 `@keydown.enter`，没绑空格；`role="button"` 直接挂在 `li` 上会盖掉列表语义 | `low` | **reject**：鼠标点击与回车都可达，键盘操作的核心路径不断；国内桌面客户端里空格触发不属日常习惯，而修它要新增按键绑定并处理 role 与 `ul/li` 的语义冲突，超出「直接改正」的规模 |
| 5 | `StatisticsView.vue` 模板 | 首次进入且库为空时，`v-else` 的「按副本/按角色」空面板会先渲染一帧，`el-empty` 要等 `loading` 结束才出现 | `low` | **reject**：`v-loading` 遮罩盖在上面，且只持续首次查询的几十毫秒 |
| 6 | 本 plan 的 Code Map | 引用的行号（如 `COUNTED_RAID_SQL` 第 256 行、`buildWhere` 第 44 行）已随本次改动漂移 | `false`（对代码而言） | **reject**：只指出文档行号过时，没有指名任何代码缺陷或偏离；实际口径与结构都按计划落地了，评审不改 plan 的坐标说明 |

结论：两条 `medium` 均在本轮内修掉（都是「数字错了但不报错」这一类），无 `intent_gap`、无 `bad_plan`，不触发 loopback。修复后 `npx vitest run` 32 文件 / 271 用例全绿，`npm run type-check` 无错。

## Design Notes

区间只有一处定义：`from`/`to` 是 ISO 字符串，账本侧一直是 `datetime(r.started_at) >= datetime(?)`，统计侧照抄同一表达式而不是自己写 `substr(started_at,1,10)`——`started_at` 里混着 `+08:00` 与 `Z`，截字符串会把跨零点几小时算错月。

下钻 URL 形如 `/ledger?character=素霏&from=2026-12-01T00:00:00.000Z&to=2026-12-31T15:59:59.999Z&stats=included`。账本页只认字符串型 query，数组与空值忽略。

## Verification

**Commands:**
- `npx vitest run tests/character-stats.test.ts tests/ledger-query.test.ts tests/statistics-consistency.test.ts` -- 期望：全绿
- `npm run type-check` -- 期望：无输出错误
- `npx vitest run` -- 期望：全量通过，无新增失败


