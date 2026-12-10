---
title: 'E02-S5 人工记录账本'
type: feature
ticket: ''
created: '2026-12-10'
status: built
baseline_revision: '82f2fe88dd458f619682ad5e62f15715dc5a8939'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: [quick]
review_loop_iteration: 0
context:
  - doc/requirements.md
  - doc/architecture.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** CAP-3、FR-03-4、KR-2.1

**Problem:** 自动记账依赖游戏侧归档，归档解不出来或者人忘了开工具，那一天就是空白。用户打了两场副本，账本却是 0 条，没有任何补救手段。

**Approach:** 账本顶栏的「记一笔」现在是个 disabled 的死按钮。把它接上：一个表单填角色、区服、心法、副本、日期（可再填一个时间，不填算当天 00:00）、收入、支出、备注，落库为 `source='manual'` 的场次，和自动记录的场次同列表、同统计、同筛选。

**Decision 2026-12-10:** 时刻由用户在表单里可选填；不填则落在所选日期的 `00:00`，列表照实显示「12-09 00:00」，不伪造开打时间。

## Boundaries & Constraints

**Always:** 写库前校验金额是有限非负数且至少一个 > 0；写入的场次 `source='manual'`、`status='confirmed'`、`totals_locked=1`（无明细可重算，锁死防止被后续导入归零）；角色按 `name + server` 复用已有档案，不重复建。

**Never:** 不做 Excel 批量导入、不从旧账本迁移；不改 `recomputeTotals` 的现有语义；手动场次不生成 `raid_loot` / `raid_accounts` 明细行（本 story 只记总额）；不做 E02-S6 的心法推断（表单里选什么就是什么）。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| FR-03-4 | 已有角色补一笔 | 角色「素霏」、收入 2000、支出 0 | 新增一条场次，列表「账本状态」显示「手动记账」，排在该角色记录里 | 无错误 |
| FR-03-4 | 新角色补一笔 | 角色名库里不存在 | 先建 `characters` 档案再落场次；表单下次能下拉到 | 无错误 |
| FR-03-4 | 两栏都是 0 | 收入 0、支出 0 | 阻止保存 | 表单内提示「收入和支出至少填一项」 |
| INV-1 | 负数 / 非数字 | 收入 -100 或空串 | 阻止保存 | 提示「金额不能为负」 |
| INV-1 | 5 人本补录 | 副本名含 `5人` | 落库但标不计入统计，备注写明 | 无错误 |
| FR-03-4 | 只填日期不填时间 | 日期 2026-12-09、时间留空 | `started_at` 落 `2026-12-09T00:00:00` | 无错误 |
| FR-03-4 | 日期时间都填 | 日期 2026-12-09、时间 21:47 | `started_at` 落 `2026-12-09T21:47:00` | 无错误 |

</frozen-after-approval>

## Code Map

- `src/renderer/views/LedgerView.vue` — 顶栏 583–587 行的「记一笔」是 disabled 占位，tooltip 写着「E02-S5 接入」；`load()` 174 行、`onChanged` 订阅 221 行复用即可；`rowClass()` 270 行现在只按 `expense > 0` 决定能不能展开，手动场次没有明细，要一并挡掉。
- `src/renderer/components/RecentEditsDialog.vue` — 对话框写法基线：`defineProps<{modelValue:boolean}>` + `update:modelValue`，`ElMessage` 提示，`append-to-body`。
- `src/main/services/ledger-store.ts` — `upsertCharacterRow` 269 行（private，需导出）、`nowIso` 59 行、`buildNote` 350 行、`parseDungeonScale`/`countsInStats`（来自 `@shared/dungeon-scale`）、`SCALE_EXCLUDED_NOTE`。所有写 `raids` 的 SQL 都在这个文件，新增写入也放这里。
- `src/main/ipc/ledger.ts` — handler 模式：先 `getDatabaseHandle()`，参数一律当不可信输入，成功才 `notifyLedgerChanged()`；`isId` / `isPlainObject` 已经在文件里。
- `src/preload/index.ts` — `ledger` 命名空间下加一个方法，保持「只暴露具体方法」。
- `src/renderer/utils/xinfa-icons.ts` — 20 行的 `XINFA` 表是 private，需要导出名字列表给下拉用（30 个心法，含门派）。
- `src/shared/types.ts` — `EditResult` 416 行带 `logId`，手动新建没有改账日志，另立 `ManualRaidResult`。

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/types.ts` — 新增 `ManualRaidInput`（characterName、server、school、dungeonName、startedAt、income、expense、note）与 `ManualRaidResult`（`{ok:true,raidId}` | `{ok:false,reason}`） — 主进程与渲染层共用一份形状
- [x] `src/main/services/ledger-store.ts` — 导出 `upsertCharacterRow`；新增 `createManualRaid(db, input)`：校验金额 → 建/取角色（心法非空时一并写 `school`，但 `school_confirmed` 保持 0）→ 插入 `raids`（`source='manual'`、`status` 按规格 `confirmed`/`excluded`、`totals_locked=1`、`content_hash=NULL`、`source_file=NULL`）→ 返回 id — 写入集中在一个文件
- [x] `src/shared/ipc-channels.ts`、`src/main/ipc/ledger.ts`、`src/preload/index.ts` — 新增 `LEDGER_MANUAL_CREATE`；handler 校验对象与字段类型，失败返回中文原因；成功后 `notifyLedgerChanged()` — 走现有通道约定
- [x] `src/renderer/utils/xinfa-icons.ts` — 导出 `XINFA_NAMES`（含门派分组） — 表单下拉数据源，零联网
- [x] `src/renderer/components/ManualRaidDialog.vue` — 表单：角色（可下拉已有 + 允许输入新名）、区服、心法、副本名、日期、时间（可选）、收入、支出、备注；日期与时间合成 `startedAt`，时间留空按 `00:00`；收入/支出用 `el-input-number` 限 ≥0；保存前本地先拦「都为 0」；成功后 `ElMessage.success` 并 `emit('done')` — 交互对齐 RecentEditsDialog
- [x] `src/renderer/views/LedgerView.vue` — 启用「记一笔」，挂对话框，`done` 后 `load()`；`rowClass()` 对手动场次不加展开箭头，展开入口同样拦住 — 不做空展开
- [x] `tests/manual-entry.test.ts` — 覆盖 I/O 矩阵五行 — 内存库直测服务层

**Acceptance Criteria:**
- FR-03-4: WHEN 用户填收入 2000、支出 0 并保存，the system shall 在账本列表出现一条「手动记账」场次，聚合与统计同步变化
- FR-03-4: WHEN 保存了一个库里没有的角色名，the system shall 新建角色档案，且再次打开表单能从下拉里选到
- FR-03-4: WHEN 收入与支出都填 0，the system shall 阻止保存并提示，数据库无新行
- KR-2.1: WHEN 用筛选「账本状态 = 手动记账」，the system shall 只返回人工补录的场次

## Implementation Notes

- 2026-12-10 实现完成，提交前状态：`npx vitest run` 191 通过（新增 11 条），`npm run type-check` 干净。
- **与 `doc/architecture.md` §10 的偏离**：架构写的是「手动追加 → 建 raids + 2 条 raid_accounts + 写 edit_logs(action='insert')」。本次按计划只写 raids 总额并置 `totals_locked=1`，不写明细、不写 edit_logs。理由已记在 Design Notes：补录没有可对账的明细，凭空造两条 kind='manual' 的收支行只会让「支出明细」出现没有装备名的假条目。这一节架构文档需要后续统一修订。
- `upsertCharacterRow` 导出后加了一层保护：`label` 为空时不再更新 `role_dir`。否则人工记账碰一下已有角色，就会把它和游戏目录的绑定抹成空——那会让后续导入认不出这个角色。
- 时间合成抽到 `src/shared/manual-raid.ts` 的 `composeManualStartedAt`，因为它既要不依赖 dayjs（主进程与渲染层都要能用），又要能被单测直接覆盖「留空按 00:00」这条矩阵行。
- 顶栏「记一笔」在示例数据模式下仍然禁用（示例数据不写库），这是刻意保留的，不是漏改。
- 截图：`release/screenshots/manual-dialog.png`（表单）、`release/screenshots/ledger-manual.png`（手动记账行，无展开箭头）。

## Plan Change Log

## Review Triage Log

- 2026-12-10 第 1 轮（quick）。3 条发现，1 条实修，1 条拒收，1 条转入待办。
  - **medium / patch**：表单选中已有角色时不带出区服，用户漏填会存成「未知」档案，同一个人的账分裂成两条（正与 Design Notes 里写的目标相反）。→ 已修：`onCharacterChange` 选中即回填区服与心法；回填只在能唯一命中时发生，手工输入的新名字不受影响。修复后 `vitest run` 仍 191 全绿。
  - **low / 拒收**：`createManualRaid` 里「建角色」与「插入场次」没包事务，理论上 raid 插入失败会留一条没有场次的角色档案。→ 现实可达性为零（同库同连接，插入失败只可能是磁盘错误，那时整库都不可用），而修法要加事务包装、扩大改动面。
  - **maybe-false / defer**：手动场次（`totals_locked=1`）与自动场次走合并时金额口径未验证——若手动那条被当成 keep，明细并进来但总额锁死不动。→ 待定：需在 E02-S1 的合并用例上补一条「keep 为手动场次」的场景才能定性。

## Design Notes

- **为什么不写 `raid_accounts` 明细**：直接写总额 + `totals_locked=1` 最省事，也不会让「支出明细展开」出现一堆没有装备名的假条目。代价是手动场次在支出下钻里是空的，所以干脆不给展开入口。
- **为什么不复用 `insertRaidRow`**：它把 `source='auto'`、`status` 由规格决定、`content_hash` 必填写死了。手动场次三处都不同，硬塞参数只会让签名变成一行开关，不如在同一个文件里写第二段 INSERT。
- **角色名匹配口径**：`name + server` 唯一，和 `upsertCharacterRow` 一致。区服留空存「未知」，和自动导入取不到区服时的表现一致，避免同一个人分裂成两条档案。
- **心法**：填了就写 `school`，但 `school_confirmed` 留 0，把「用户确认过」的语义留给 E02-S6。
- **时间**：表单多一个可选 `el-time-select`（15 分钟粒度）。留空就落 `00:00`，宁可显示得像补录，也不编一个看起来真实的开打时间。合成时用 `dayjs(`${date} ${time || '00:00'}`)`，避免手拼字符串出时区错。

## Verification

**Commands:**
- `npx vitest run tests/manual-entry.test.ts` — expected: 全绿
- `npm run type-check` — expected: 无错误
- `npx vitest run` — expected: 全量通过（当前 180 条）
- `git status --short` — expected: 只多出计划与新增文件

**Manual checks:**
- 起 `npx electron-vite dev`，账本页点「记一笔」，确认表单可选已有角色、可输入新角色名，时间留空保存后列表显示「00:00」，保存后出现「手动记账」徽章
