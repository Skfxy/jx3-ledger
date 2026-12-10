---
title: 'E02-S6 角色心法确认与档案'
type: feature
ticket: 'E02-S6'
created: '2026-12-10'
status: built
baseline_revision: '01ff19c6cf8682e05aa78acd760341558397933e'
route: full
route_source: auto
risk: medium
review: quick
review_source: auto
lenses_ran: []
review_loop_iteration: 0
context:
  - doc/architecture.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-02-raid-ledger.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** CAP-2（解析与归并）、OKR-KR-1.1（epic 级，未按条拆分）

**Problem:** 心法现在只能是空值或用户在「记一笔」时顺手填的一个字符串；账本列表 26 个角色里绝大多数显示「心法待识别」，头像图标退化成统一的问号圆点。用户打完本要自己去角色页逐个补，补完也不知道补得对不对。

**Approach:** 角色档案成为心法的唯一权威：导入/补录时若该角色 `school_confirmed = 0`，在角色页弹一次心法选择，选完写 `school` 并置 `school_confirmed = 1`，此后不再询问；角色页心法列永远可点改，改动立刻反映到全部历史场次（列表 join 的是 `characters.school`，不回填）。

## Boundaries & Constraints

**Always:**
- 心法写入必须同时置 `school_confirmed = 1`，没有「有值但未确认」的中间态。
- 已确认角色的心法，只能被人在角色页改动，禁止任何推断覆盖。
- 心法取值必须落在 `XINFA_OPTIONS` 的 30 个心法内（含「未识别」以外的真实心法），不接受自由文本。

**Never:**
- 不做多心法并行统计（一个角色同时记两条心法）。
- 不新增 `raids.school` 字段，不做历史回填脚本。
- 不在数据源未通的情况下伪造推断结果（例如按角色名猜门派）。
- 不动 `.jx3dat` 解密路线，不引新依赖。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| OKR-KR-1.1 | HAPPY_PATH | 角色 `school_confirmed = 0`，选择「北傲诀」 | 写入 `school='北傲诀'`、`school_confirmed=1`；pending 列表不再含该角色 | 无错误 |
| OKR-KR-1.1 | ALREADY_CONFIRMED | 角色已确认，再次查询 pending | 该角色不出现 | 无错误 |
| CAP-2 | MANUAL_OVERRIDE | 已确认角色把心法改为「霸刀」 | 角色页与全部历史场次同步显示霸刀；`school_confirmed` 保持 1 | 无错误 |
| CAP-2 | INVALID_SCHOOL | 传入空串或不存在的门派 | 拒绝写入，返回 `{ ok: false }` | 主进程返回失败，UI 提示一句 |
| CAP-2 | SKIP | 用户点「稍后再说」 | 不写库，pending 保留；本次会话不再弹 | 无错误 |

</frozen-after-approval>

## Code Map

- `src/main/database/migrations/001_init.sql:14-26` — `characters` 已有 `school`、`school_confirmed`，**不改表结构**
- `src/main/services/ledger-query.ts:259-302` — `queryCharacters` 已返回 `school` 与 `schoolConfirmed`，角色页直接用
- `src/main/services/ledger-query.ts:147`、`:576` — 账本列表的 `xinfa` 来自 `JOIN characters`，改一处即同步历史（验收 3 靠这个，不需回填）
- `src/main/services/ledger-store.ts:380-395` — `createManualRaid` 注释明确「只写值、不置 school_confirmed：那一位留给 E02-S6」，本战术语在此落地
- `src/main/ipc/ledger.ts` — handler 注册范式：入参用 `text()`/数字校验后再进 service
- `src/shared/ipc-channels.ts` — 频道常量，新增必须同步 preload
- `src/renderer/utils/xinfa-icons.ts` — `XINFA_OPTIONS`（30 条，含门派）、`xinfaVisual()`、`schoolOfXinfa()`
- `src/renderer/views/CharactersView.vue:96-103` — 心法列与「心法未确认」tag 的挂点
- **不改**：`LedgerView.vue` 的心法图标渲染、`dungeon-scale.ts`、`ledger-edit.ts`

## Tasks & Acceptance

**Execution:**
- [ ] `src/main/services/character-school.ts` -- 新增 `setCharacterSchool()` / `listUnconfirmedCharacters()` / `inferSchoolFor()` -- 写库、待确认查询、三级推断骨架集中一处
- [ ] `src/shared/ipc-channels.ts` -- 加 `character:school-set`、`character:school-pending` -- 频道与 preload 同源
- [ ] `src/main/ipc/ledger.ts` -- 注册两个 handler，校验 `characterId` 为正整数、心法在允许集合内 -- 不把校验交给渲染层
- [ ] `src/preload/index.ts`、`src/preload/index.d.ts` -- 显式暴露 `setCharacterSchool` / `listPendingCharacters` -- 禁止透传
- [ ] `src/renderer/components/SchoolPickerDialog.vue` -- 待确认角色逐个选心法，带「稍后再说」 -- 一次性问完，不每场问
- [ ] `src/renderer/views/CharactersView.vue` -- 心法列可点改；进页面先查 pending 再弹 -- 档案页是唯一权威入口
- [ ] `tests/character-school.test.ts` -- 覆盖 I/O 矩阵 5 条 + 历史同步 1 条 -- 把「改一处同步历史」钉成测试

**Acceptance Criteria:**
- OKR-KR-1.1: WHEN 一个新角色首次入账且推断无结果, the system shall 弹一次心法选择，选完写库，该角色再入账不再询问
- OKR-KR-1.1: WHEN 角色 `school_confirmed = 1`, the system shall 直接显示心法且不重新推断
- CAP-2: WHEN 把心法从「北傲诀」改成「霸刀」, the system shall 让该角色名下全部历史场次同步显示霸刀
- CAP-2: WHEN 已确认角色再次导入, the system shall 保留人工值，不被推断结果覆盖

## Implementation Notes

- `src/shared/xinfa.ts` 新增：30 条心法从渲染层搬到 shared，主进程拿同一份当写入白名单。渲染层的 `xinfa-icons.ts` 改成从这张表派生，`XINFA_OPTIONS` 的对外形状没变，调用点零改动。
- `character-school.ts` 的三个函数都不碰 `raids`：验收 3「历史同步」是靠 `JOIN characters` 天然实现的，测试里用一场真实场次验证了——改心法后 `queryCharacters` 立刻反映，`netTotal` 不动。
- `inferSchoolFor()` 里两个 provider 恒返回 `null` 并写明原因。这是**故意留的空**，不是待办：写一个按角色名猜门派的兜底会把错误值写进 `school_confirmed = 1` 的权威列，且用户无法察觉。
- 「稍后再说」用 `src/renderer/utils/ui-session.ts` 的模块级开关（关掉应用即重置），不是组件内 ref——换页面再回来不该重新弹。
- 角色页「心法未确认」小标签删掉了：心法列本身已是下拉且空值显示「未识别」，标签只是把同一件事说第二遍。卸下的辨识压力由进页面那次弹框承担。
- 心法列下拉常驻但去边框，悬停才显形，宽度给满整列——否则箭头孤立在文字外面一段距离，看起来像坏掉的图标。

## Plan Change Log

- **2026-12-10 实施期调整** — 原计划写「心法列可点改」并保留「心法未确认」标签。实施后标签与下拉占位「未识别」重复，删标签；避免的坏状态是一列里两处都在说"没填心法"。

## Review Triage Log

- **2026-12-10 quick（自评审）** — high 0 / medium 1 / low 2 / false 0。
  - medium（已修）：`tests/character-school.test.ts` 首版种子数据三行同名，撞 `UNIQUE(name, server)`，用例本身写不出来；改成可传名字的种子函数。
  - low（已修）：角色页 `school-select` 初版固定 132px，箭头离文字过远；改为宽度 100%。
  - low（已修）：弹框下拉与输入框同宽，门派分组标签被挤；加 `:fit-input-width="false"`。

## Design Notes

- **不新增 `raids.school`**：列表与统计的 `xinfa` 全部来自 `JOIN characters`（`ledger-query.ts:147`、`:576`），所以改 `characters.school` 一行即覆盖历史。验收 3 不需要回填脚本，也不需要写测试去遍历场次。
- **推断器只搭骨架，不塞假实现**：`inferSchoolFor()` 按「战斗统计 → 聊天关键词」顺序调 provider，两个 provider 当前恒返回 `null`，注释写明数据源未通。宁可让用户手动选一次，也不让程序猜一个错门派——猜错会直接污染头像与筛选。
- **「稍后再说」是会话级跳过**：不落库、不打标记，下次进角色页还会问。理由：静默永久跳过会让「心法未确认」永远留在列表里，而每进一次页面问一次的成本极低。

## Verification

**Commands:**
- `npm run type-check` -- expected: 无输出即通过
- `npx vitest run` -- expected: 全部通过，新增 `tests/character-school.test.ts` 全绿

**Manual checks:**
- 角色页点心法 → 选「霸刀」→ tag「心法未确认」消失，账本列表同一角色历史行头像旁文字随之为霸刀
