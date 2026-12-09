---
story: E02-S4
title: 行内改账、留痕与撤销
type: feature
created: '2026-12-09'
status: built
baseline_revision: 53b60edd212ba0defe392850a241c37641124a41
route: full
route_source: auto
risk: medium
context:
  - _bmad-output/prd-jx3-ledger/tickets/epic-02-raid-ledger.md
  - doc/requirements.md
---

# E02-S4 · 行内改账、留痕与撤销

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** FR-03-3、CAP-3

**Problem:** 插件记错金额时，用户只能看着错的数。手工记的场次更是没法参加合计。要能就地改，改完能查是谁改的、能撤回去，而且下一次扫描不能把它改回来。

**Approach:** 收入、支出两列各挂一个铅笔，点开就地编辑，回车保存、Esc 取消。改金额直接写 `raids` 的三个总额并上锁，让自动重算不再覆盖它；每次修改写一条 `edit_logs`，撤销按快照把原值覆盖回去。

## Boundaries & Constraints

- 只能改收入与支出；净额是算出来的，不给入口
- 不做批量改、不做跨场次迁移金额
- 已排除的场次不改金额（它本来就不进统计，改它等于把矛盾藏起来）

</frozen-after-approval>

## Design Notes

**为什么直接改总额，而不是补一条调整明细。**明细里的金额只能是非负数，收入从 2000 改到 1500 拿不出任何一条明细来解释这个 -500。所以只能改 `raids.income_total / expense_total / net_total`，再用 `totals_locked` 挡住 `recomputeTotals()`。

**锁的边界。**拆分是结构性操作，明细都换过一轮，旧锁没有意义——`splitRaid` 会先把源场次的锁清掉再重算。合并只看 `draft` 状态，改过金额的场次已经是 `confirmed`，自然进不来。

**撤销不重算，直接覆盖回原值。**`before` 里存的是这次修改之前的三 个数，本身可能就是上一次手改的结果；重算只会算出明细的和，反而把更早的一次修改也抹掉。

**前端把编辑值存成字符串。**用数字分不清「清空」和「0」——前者该拦，后者合法。提交前用 `/^\d+(\.\d+)?$/` 过一遍，比 `Number()` 更早挡住 `12a`、`1e3`、`-100`。

**Enter 与 blur 会连着触发两次提交。**提交前先把 `editing` 置空，第二次进来直接返回；失败再把编辑态与原来的字一起还给用户，不用重新点铅笔。

## Implementation Notes

- `src/main/database/migrations/003_raid_totals_lock.sql`：新增 `raids.totals_locked`，默认 0
- `src/main/services/ledger-store.ts`：`recomputeTotals` 见锁跳过
- `src/main/services/ledger-edit.ts`：新增 `adjustRaidTotals`、`AdjustSnapshot`；`undoEdit` 支持 `adjust`；`splitRaid` 清锁后重算；`listRecentEdits` 输出改金额记录
- `src/shared/ipc-channels.ts` + `src/main/ipc/ledger.ts` + `src/preload/index.ts`：新通道 `ledger:adjust`
- `src/renderer/views/LedgerView.vue`：两列铅笔、就地输入、非法值拦截、失败回退编辑态
- `src/shared/types.ts`：`EditLogEntry.op` 增加 `'adjust'`

**列宽**：铅笔用绝对定位，不占列宽。金额列加宽 12px 会把行尾的拆分/查看按钮挤出屏幕——第一版就是这么翻车的。

## Verification

- `npm run type-check` 通过
- `npm test`：**166 passed / 22 files**（新增 `ledger-adjust` 7 条；`importer` 增加「改过金额再导入不覆盖」1 条；两处迁移版本断言补 003）
- UI 验证（headless + 注入 electronAPI，两行真实形状数据）：
  - 4 个铅笔（2 行 × 收入/支出）
  - 点铅笔出现输入框，值回填 2000
  - 输入 `-100` 回车 → 提示「填一个不小于 0 的数字」，`adjust` 未被调用，仍停在编辑态
  - 输入 `2100` 回车 → 调用 `adjust(1, 'income', 2100)`，退出编辑态，行值变 `2,100`
- 截图：`release/screenshots/ledger-edit-idle.png`、`-input.png`、`-invalid.png`

## Open

- 改完金额后展开的支出明细会重新拉取，展开态丢失（`load()` 清缓存）。要不要记住展开行，等真实使用后再看
- 「已排除的场次不改」是本次的取舍；如果用户要求改，需要先想清楚它和统计口径的关系
