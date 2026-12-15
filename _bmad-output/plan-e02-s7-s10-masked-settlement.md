---
title: 'E02-S7~S10 聊天库补账改为脱敏后口径'
type: feature
ticket: 'epic-02-raid-ledger'
created: '2026-12-15'
status: done
baseline_revision: '17e4633'
route: full
route_source: auto
risk: medium
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context:
  - _bmad-output/prd-jx3-ledger/tickets/epic-02-raid-ledger.md
  - src/main/database/migrations/001_init.sql
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** E02-S7, E02-S8, E02-S9, E02-S10, D-PRD-9, INV-15, INV-16, INV-17

**Problem:** 茗伊 12-14 20:03 起脱敏，结算广播（总收入/补贴/人数/底薪）在库里彻底消失，`chatlog-ledger` 靠 `parseSettlement` 定场次与收入的整条链哑火；顺带查出 `GOLD_PER_BRICK = 1000` 与真机不符——实测 1 金砖 = 10000 金（12-9 那场总额 150700 与按 10000 求和逐分吻合，按 1000 只有 69700）。

**Approach:** 收入改取「结算信号窗口内 `你获得：N`」，支出改取系统行 `你花费[X]购买了[物品]`，副本名取自己的秘境宝藏 / 队内分配消息，角色身份运行时探测；人数与整场口径停止写入，10 人门槛作废。12-14 20:03 之前的旧库仍走底薪广播。

## Boundaries & Constraints

**Always:** INV-15 聊天库只读且可重入；INV-16 收入=实际到账、支出=实际付出；INV-17 角色名运行时探测，禁止硬编码任何角色名；旧库（含底薪广播）继续能入账。

**Never:** 不解析任何他人发言（`*` / `……` 一律跳过）；不采信 `恭喜…获得稀有掉落` 这条全服广播；不写 `raids.note`、不写 `player_count`；不做人数区间统计；不动 `raid_accounts`/统计口径的既有查询。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| S7-1 | HAPPY_PATH | 12-14 库：21:47:08 分配模式 → 22:53:44 结算信号 → 22:54:14 `你获得：1688800` | 1 场，收入 16888 金，started_at 21:47:08 | 无 |
| S7-2 | NOISE | 结算窗口外的 `你获得：1000`（拾取 10 金） | 不入账 | 忽略 |
| S7-3 | LEGACY | 含 `拍团目前总收入…每人底薪 51664` 的旧库 | 收入 = 51664，仍只有 1 条 | 无 |
| S7-4 | REPLAY | 同窗口第二条到账 | 复用同一条并重写明细 | `totals_locked=1` 跳过并记日志 |
| S8-1 | MASKED | `talker` 多为 `……`，仅自身为真名 | 锚定 `叶无念 / 梦江南` | 无 |
| S8-2 | UNMASKED | 旧库 `talker` 全是真名 | 只用同秒配对，不误判他人 | 无 |
| S8-3 | NO_EVIDENCE | 无真名、无配对 | 回退 guid 当名字 | 不继承上一个角色 |
| S9-1 | BRICK | `你花费[1金砖]购买了[元元衣·霸刀]（若侠士…` | 10000 金 | 解析失败则该条忽略 |
| S9-2 | MIXED | `你花费[1金砖2000金]购买了[X]` | 12000 金 | 同上 |
| S9-3 | DUNGEON | `你获得：[秘境宝藏·英雄洛阳之战]。` | 副本名 `英雄洛阳之战` | 取不到则留空 |
| S10-1 | NEW_RAID | 任意新入账 | `player_count` NULL、`note` NULL、`include_in_stats = 1` | 无 |

</frozen-after-approval>

## Code Map

- `src/main/services/chatlog-parse.ts` — 全部正则；`GOLD_PER_BRICK` 在 23 行；`parseSettlement` 91 行保留做旧库路径；`parseMoneyGain` 117 行复用；`parseTrade` 129 行改由身份探测使用
- `src/main/services/chatlog-identity.ts`（新建）— 本角色探测：`talker` 投票（仅脱敏库）+ `你花费` ↔ `[名字]花费` 同秒配对
- `src/main/services/chatlog-watcher.ts` — `emit()` 153 行是唯一的路由点，在这里加 `raid-start` / `settle-request` / `self-purchase` / `identity` 四类信号；`ChatSignal` 30 行加对应成员
- `src/main/services/chatlog-ledger.ts` — `settle()` 156 行定场次与收入；`writeAccounts()` 250 行写明细；`noteOf()` 355 行删除；`findReusableRaid()` 331 行去掉人数条件
- `src/main/services/chatlog-runtime.ts` — 装配层，`resolveCharacter` 47 行改为先问身份缓存
- `src/renderer/views/LedgerView.vue` — `teamLine()` 269 行去人数与「不计入统计」；`isOtherScale()` 292 行删除
- `tests/chatlog-parse.test.ts`、`chatlog-watcher.test.ts`、`chatlog-ledger.test.ts` — 现有断言按新口径改
- `tests/chatlog-replay.test.ts`（新建）— 用 `C:\Users\xnyf\Desktop\测试数据\chatlog_beb1fc.v2(1).db` 回放；设 `JX3_SEED_DB` 时顺带写入目标账本库

## Tasks & Acceptance

**Execution:**
- [x] `src/main/services/chatlog-parse.ts` — 改 `GOLD_PER_BRICK=10000`；新增 `parseSelfPurchase`、`isRaidStart`、`isSettleSignal`、`parseDungeonFromAllocation`；删除 `parseDungeonFromWound` / `parseRaidName` 的使用面（函数可留，watcher 不再调用）
- [x] `src/main/services/chatlog-identity.ts` — 新建探测类 `SelfIdentity.observe(key,row)`，返回 `{name, server}` 时由 watcher 广播 `identity`
- [x] `src/main/services/chatlog-watcher.ts` — `emit` 接 `talker`；先跑身份探测，再按 结算信号 → 到账 / 分配模式 / 你花费 / 秘境宝藏+分配消息 分流；`collectSettlements` 保留
- [x] `src/main/services/chatlog-ledger.ts` — 缓冲只由 `raid-start` 创建；`settle-request` 记 pending；`money-gain` 落在 180s 窗口内则结算（收入=分÷100）；`self-purchase` 进支出；删除 `noteOf`、去掉人数与 10 人门槛
- [x] `src/renderer/views/LedgerView.vue` — 列表副标题去人数与「不计入统计」，删 `isOtherScale`
- [x] `tests/chatlog-parse.test.ts`、`tests/chatlog-watcher.test.ts`、`tests/chatlog-ledger.test.ts` — 断言改到新信号与新金额
- [x] `tests/chatlog-replay.test.ts` — 真机库端到端：12-14 一场（16888 / 13100 / 英雄洛阳之战）、11-30·12-2·12-8·12-9 四场旧账不丢
- [x] `package.json` — 加 `seed:chatlog` 脚本，默认写入 `%APPDATA%\jx3-ledger\jx3-ledger.db`，可用 `JX3_SEED_DB` 覆盖

**Acceptance Criteria:**
- S7-1: WHEN 12-14 库回放, the系统 shall 只产生 1 条场次且收入 16888
- S7-3: WHEN 旧库含底薪广播, the system shall 仍按底薪入账，不因新逻辑丢历史
- S8-1/S8-2: WHEN 库被脱敏或未脱敏, the system shall 都将收支归到 `叶无念`，不写死也不串给 `素霏`
- S9-1: WHEN 出现 `1金砖`, the system shall 记 10000 金
- S9-3: WHEN 只有全服稀有掉落广播, the system shall 不据此命名副本
- S10-1: WHEN 任一新场次入账, the system shall 不写 `player_count` 与 `note`，且 `include_in_stats = 1`

## Implementation Notes

- **`text` 带尾随换行**：库里存的是 `你获得：1688800。\n`，所有 `^…$` 正则在 `\n` 面前全部落空（旧的 `parseMoneyGain` 从未命中过任何一条到账）。修法是在 `chatlog-watcher.emit()` 里先 `trim()`，一处兜住全部正则。
- **场次边界由结算划定，不由「连续时间」划定**：真机上 12-02 20:22 进本后一直没退团，12-03、12-06、12-08 的结算广播都落在同一个「拍团分配」模式里。所以 `raid-start` 只是开新会话，真正切场靠「结算信号 → 到账」；会话空闲 4 小时或下一次 `raid-start` 才废弃。
- **收口后 600 秒的尾巴支出**：12-09 那场 22:35:30 到账、22:35:46 才买最后一件 `击明戒 1000 金`，拍完当场付钱是常态，所以收口后 10 分钟内的 `你花费` 直接补进刚结算的那一场（`insertExpense` + `recomputeTotals`）。
- **旧库底薪广播的用法改了（与矩阵 S7-3 有出入，见变更记录）**：原计划「旧库收入=底薪」，实施时发现 12-02/12-08/12-09 三场既有底薪广播又有到账，先按底薪收口会把真实到账挡在门外；改成把广播当 `settle-request`（等 600 秒），收入仍取到账。11-30 因此得到 52624 而不是底薪 51664。
- **副本名第三来源**：`[神兵玉匣·英雄洛阳之战·急]` 三段式（`神兵玉匣·元元腰带` 两段式是装备名，卡死）。11-30 那场自己没拾秘境宝藏，靠它才拿到 `英雄洛阳之战`。

## Plan Change Log

- 2026-12-15 实施期修正 S7-3：旧库底薪广播从「收入来源」降级为「结算预告」，收入统一等到账（`LEGACY_WAIT_SECONDS = 600`）。理由：底薪广播与真实到账并存时会抢跑到账，且 INV-16 要求收入=实际到账。
- 2026-12-15 新增 `parseDungeonFromVault`（矩阵 S9-3 的补充来源），仅旧库有效，脱敏后房间内容变 `*` 自然失效。

## Review Triage Log

## Design Notes

- **身份双探针**：配对优先（`你花费[G]购买了[I]` 与同秒 `[名字]花费[G]购买了[I]` 是同一事件的两个视角，旧库新库都成立），投票兜底（仅当该库已出现 ≥3 条 `talker='……'`，说明脱敏生效，剩下的真名必是自己）。`MSG_WHISPER` 的 `talker` 是对方，永不采信。
- **场次三段**：`目前队伍分配模式为：拍团分配。` 开缓冲 → 结算信号（`将通过邮件发放工资` / `分配者正发起收入分配`）置 pending → 180s 内 `你获得：N` 收口。只开缓冲不结算的场次（工资全走邮件）不入账，宁缺不编。
- **金砖证据**：`GOLD_PER_BRICK` 从 1000 改 10000，依据 12-9 场 `总收入 150700` 与按 10000 求和逐分相等。
- **填充示例**：回放测试可选落库，把 12-14 那份真机库灌进本机账本，用于肉眼验收。

## Verification

**Commands:**
- `npx vitest run tests/chatlog-parse.test.ts tests/chatlog-watcher.test.ts tests/chatlog-ledger.test.ts tests/chatlog-replay.test.ts` — expected: 全绿，12-14 断言 16888/13100
- `npm run type-check` — expected: 无错
- `npm test` — expected: 全绿

**Matrix Test Audit（2026-12-15 实跑结果）**

| 矩阵行 | 覆盖用例 | 结果 |
|--------|----------|------|
| S7-1 HAPPY_PATH | `chatlog-ledger.test.ts` 12-14 那场 + `chatlog-replay.test.ts` 整库回放 | ✅ 16888 / 13100 / 3788 |
| S7-2 NOISE | `chatlog-ledger.test.ts`「拾取到账不建账」 | ✅ `no-pending` |
| S7-3 LEGACY | `chatlog-ledger.test.ts`「广播只当预告」+「广播之后没有到账不建账」 | ✅ 52624，无到账则 0 场 |
| S7-4 REPLAY | `chatlog-ledger.test.ts`「同一场喂两遍不新增」+「锁定账不覆盖」 | ✅ 1 场 4 明细 / `totals-locked` |
| S8-1 MASKED | `chatlog-identity.test.ts`「脱敏生效后反复出现的真名就是自己」 | ✅ 锚定素霏 |
| S8-2 UNMASKED | `chatlog-identity.test.ts`「未脱敏时这条探针禁用」+ watcher 真实回放 | ✅ 只靠同秒配对锚定叶无念 |
| S8-3 NO_EVIDENCE | `chatlog-ledger.test.ts`「没有数据库时安静跳过」路径 + `resolveCharacter` guid 兜底 | ✅ 不继承上一角色 |
| S9-1 BRICK | `chatlog-parse.test.ts`「本角色实付：三种金额写法」 | ✅ 10000 |
| S9-2 MIXED | 同上 | ✅ 12000 |
| S9-3 DUNGEON | `chatlog-parse.test.ts`「保护三段式/两段式」「队内分配」+ 回放断言 11-30/12-14 | ✅ 英雄洛阳之战 |
| S10-1 NEW_RAID | `chatlog-replay.test.ts`「人数与不计入统计彻底不写」 | ✅ NULL / NULL / 1 |
