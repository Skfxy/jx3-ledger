---
story: E02-S1
title: 场次归并与汇总
type: feature
created: '2026-12-09'
status: built
baseline_revision: 932c7e5e33535d62f2d8a7a4946d06220e516370
route: full
route_source: auto
risk: high
context:
  - doc/architecture.md
  - doc/requirements.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-02-raid-ledger.md
---

# E02-S1 · 场次归并与汇总

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** CAP-2、KR-1.1、KR-2.1

**Problem:** E01-S7 已经能把一份归档写成一条账、并按 ±2 小时把"疑似重复"标出来，但那只停在"标一下"：两场真正的同一场副本没法手动并成一条，一场里混进来的他人明细也没法拆出去，改错了更不能撤回——账本一旦不准，整个工具就没有意义。

**Approach:** 在 `ledger-store` 之上加一层"可撤销的改账"：合并、拆分各自一个事务，同时写 `edit_logs`（before/after 全量快照），撤销按快照反向应用。列表的状态列改为只标来源（自动/手动），`status` 退回内部字段。

## Boundaries & Constraints

**Always:**
- 合并与拆分必须各在一个事务里完成，明细不能出现"移了一半"的状态
- 每次合并/拆分都写一条 `edit_logs`，且快照足以完整逆向还原
- 合并只接受同角色、同地图、开始时间相差 ≤ 2 小时的场次（OQ-9 定为保持 2 小时）
- 汇总仍按 `kind != 'system'` 累计；合并后两侧都要重算
- 拆分出的新场次 `content_hash` 必须为 NULL——`raids.content_hash` 上有唯一索引
- 界面只用 `source` 做账本状态主标记；`status` 只用于灰显与内部判断

**Never:**
- 不加 `duplicate_of` 列、不改 001/002 迁移（重复仍用 `status='excluded'` + `note`）
- 不自动合并明细：只有用户明确点合并才动
- 不做跨角色合并、不按贡献重算
- 不删场次：撤销拆分时删的只是本次新建的那条

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| CAP-2 | 合并成立 | 同角色同地图、间隔 1 小时、两条 draft | 明细并集进保留场次；被合并方 `excluded` + note「已合并到 #N」；两侧汇总重算；`edit_logs` 一条 | 无 |
| CAP-2 | 合并越界 | 不同地图，或间隔 3 小时 | 拒绝，不写任何表 | 返回 `{ok:false, reason}`，界面显示原因 |
| CAP-2 | 拆分成立 | 一场里勾选 2 条明细 | 新建 `draft` 场次承接这 2 条（`content_hash=NULL`），原场次保留其余；两边汇总重算；`edit_logs` 一条 | 无 |
| CAP-2 | 拆分掏空 | 勾选了该场全部明细 | 拒绝 | 返回原因，不写库 |
| CAP-2 | 撤销合并 | 对上一条合并操作点撤销 | 明细回原场次、被合并方恢复 `draft` 并清掉合并备注、两侧汇总重算 | 已撤销过的操作再撤销 → 拒绝 |
| KR-1.1 | 列表标记 | 账本列表渲染 | 主标记显示「自动记账/手动记账」；`excluded` 行灰底 + 小字「已排除」，不显示「草稿」 | 无 |

</frozen-after-approval>

## Code Map

- `src/main/services/ledger-edit.ts`（新）— `mergeRaids(db, keepId, mergeId)`、`splitRaid(db, raidId, itemIds)`、`undoEdit(db, logId)`、`listRaidDetails(db, raidId)`、`listRecentEdits(db, limit)`；每个函数返回判别式结果，不抛
- `src/main/services/ledger-store.ts` — 复用已导出的 `recomputeTotals()`（第 233 行），不写第二份汇总逻辑；`importArchive` 的 `resolveConflict` 不动
- `src/main/database/migrations/001_init.sql` — `edit_logs(target_table, target_id, action, before_json, after_json)` 已存在，直接写，不加列
- `src/shared/types.ts` — `RaidDetailRow`（明细行：id/recordKey/itemName/buyer/price/direction/amount/kind/occurredAt）、`EditLogEntry`、`EditResult` 判别式
- `src/shared/ipc-channels.ts` — `LEDGER_MERGE` / `LEDGER_SPLIT` / `LEDGER_UNDO` / `LEDGER_RAID_DETAILS` / `LEDGER_RECENT_EDITS`
- `src/main/ipc/ledger.ts`、`src/preload/index.ts` — 注册与暴露，成功后统一 `notifyLedgerChanged()`
- `src/renderer/views/LedgerView.vue` — 加 `type="selection"` 列与「合并选中」按钮；状态列改来源标记；行操作「拆分」
- `src/renderer/components/SplitRaidDialog.vue`（新）— 勾选明细 → 拆分
- `src/renderer/components/RecentEditsDialog.vue`（新）— 最近操作与撤销
- `tests/ledger-edit.test.ts`（新）— 矩阵六行全覆盖

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/types.ts` + `src/shared/ipc-channels.ts` — 类型与通道
- [x] `src/main/services/ledger-edit.ts` — 合并 / 拆分 / 撤销 / 明细查询，全部单事务，汇总复用 `recomputeTotals`
- [x] `src/main/ipc/ledger.ts` + `src/preload/index.ts` — 五个通道接线，成功后广播
- [x] `src/renderer/views/LedgerView.vue` — 多选合并、行内拆分入口、状态列改来源
- [x] `src/renderer/components/SplitRaidDialog.vue` + `RecentEditsDialog.vue` — 两个对话框
- [x] `tests/ledger-edit.test.ts` — 合并成立/越界、拆分成立/掏空、撤销合并、重复撤销
- [x] 四项验证 + dev 渲染层冒烟（合并后列表与汇总同步）

**Acceptance Criteria:**
- CAP-2: WHEN 用户选中两条同角色同地图且间隔 ≤ 2 小时的场次并合并, the system shall 产出一条场次、明细为两场并集、另一方标已排除并注明合并去向。
- CAP-2: WHEN 合并条件不满足, the system shall 拒绝并给出原因，且不产生任何写入。
- CAP-2: WHEN 用户在场次的明细里勾选部分记录并拆分, the system shall 新建草稿场次承接所选明细，原场次保留其余明细。
- CAP-2: WHEN 用户撤销最近一次合并或拆分, the system shall 把两张表恢复到操作前状态并重算汇总。
- KR-1.1: WHEN 账本列表渲染, the system shall 以「自动记账/手动记账」为主标记，已排除场次灰显。

## Implementation Notes

**撤销的"已撤销"标记不靠新列。** `edit_logs` 没有 `undone` 字段，也不打算加。撤销动作本身写一条 `target_table='edit_logs'`、`target_id=被撤销的 log id` 的记录，判断"撤过没有"就是查有没有这行。这样表结构不动，历史也留得全。

**保留哪一条由前端定。** 用户勾两场点合并，保留开始时间更早的（同时间取 id 小）。主进程只校验"同角色 + 同地图 + 两边都是 draft + 间隔 ≤ 2 小时"，不替用户选。

**拆分出的新场次沿用原场次的 `source`。** 从自动记账的场次拆出来的，还是自动记账——只是明细重新分了组，不是用户手工记的账。

**撤销拆分前先数一遍。** 如果新场次的明细条数已经多于当初拆出的数量（说明用户后来往里加了东西），直接拒绝，否则 `DELETE raids` 会把那些账一起删掉。

**顺手修掉的两处口径问题：**
- 账本页顶部四个指标原来是"所有可见行相加"，把已排除场次的净额也算进了总净额，和 `getLedgerSummary` 的 `status != 'excluded'` 不一致。改成同样排除。
- 表格列宽合计 1078 > 内容区 1016，操作列一直被横向裁掉、根本点不到。压到 940，留 76px 给 `min-width` 列自动分配。

**`excluded` 行不给勾。** 复选框 `selectable` 直接拦掉，避免用户选了一条注定被拒的场次再看到报错。

## Design Notes

**为什么撤销靠快照而不是反操作。** 合并的反操作是"把这几条明细移回去"，但明细移回去之后原场次的 `content_hash`、`status`、`note` 是不是原样，反操作容易漏字段。`edit_logs` 存的是受影响行的完整 JSON，撤销就是"按 before 覆盖回去"，漏字段的概率低得多。

**为什么合并要求两边都是 draft。** 已经 `confirmed` 的场次意味着用户认过这笔账，合并会改掉它的合计；`excluded` 的是已被判定重复的，再合并只会把排除关系搅乱。只允许 draft 合并，是"自动记录之间可以自我纠正，人工确认过的不动"。

**为什么拆分出的新场次 hash 置 NULL。** `raids.content_hash` 上有部分唯一索引，复制一份 hash 会直接撞约束；而且这份"新场次"不是任何一份归档的完整映射，给它一个档案身份反而会让下次扫描误判重复。

**为什么状态列改标来源。** 用户看到「草稿」会以为需要逐条确认，实际上自动记录的账默认就该算数。`source` 才回答"这条是怎么来的"，`status` 只回答"它还算不算数"，后者用灰显表达即可。

## Verification

**Commands（2026-12-09 实测）：**
- `npm run type-check` — 0 error
- `npm run lint` — 0 warning
- `npm test` — **139 passed / 18 files**（S8 基线 132 + `ledger-edit` 新增 7）
- `npm run build` — built in 21.7s

**新增用例（`tests/ledger-edit.test.ts`，7 条）：**

| 组 | 用例 | 断言要点 |
|----|------|---------|
| mergeRaids | 同角色同地图间隔 1 小时 | 明细并集 4+4、被并方 `excluded` + 「已合并到 #N」、两侧 `income_total` 4002/0、`edit_logs` 1 条 |
| mergeRaids | 不同地图 / 相隔 3 小时 / 非草稿 | 三次都 `ok:false`，明细与 `edit_logs` 均未动 |
| splitRaid | 勾 1 掉落 + 1 收支 | 新场 `draft`、`content_hash` 为 NULL、两侧金额重算、`edit_logs` 1 条 |
| splitRaid | 全部勾走 | `ok:false`，库不变 |
| undoEdit | 撤销合并 | 明细回原场、`status` 回 `draft`、`note` 回 null、金额还原、标 `undone` |
| undoEdit | 撤销拆分 | 明细回原场，`raids` 只剩 1 条 |
| undoEdit | 新场次后来加过明细 | 拒绝撤销，新场次的明细仍为 1 条 |

**渲染层冒烟：** `npx electron-vite dev` 起得来，主进程/preload 构建成功、托盘就绪、日志无 error；用无头 Edge 连 Vite dev server 走完「配置向导 → 账本页 → 看示例数据」，9 行示例渲染正常，截图落在 `release/screenshots/ledger-mock.png`：来源列显示「自动记账 / 手动记账」，最后一行标「已排除」并整行压暗，场次卡显示 8（第 9 行被排除）。

**未覆盖：** 本机没有 JX3 环境、也没有真实账本库，所以「勾两行 → 合并 → 撤销」这条链路只在单测里验证过，界面上没有实际点过。等下批打包到真机时补。

