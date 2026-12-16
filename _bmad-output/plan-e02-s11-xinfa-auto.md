---
title: 'E02-S11 角色心法自动识别（角色统计库 + 战斗日志）'
type: feature
ticket: 'E02-S11'
created: '2026-12-16'
status: built
baseline_revision: 'c0b22c50aca4023e4125b3189f54f96b013ff81b'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
context:
  - doc/architecture.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-02-raid-ledger.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 账本/角色页的门派心法图标现在靠用户在角色页手动选。真机实测茗伊本地已有两份能定心法的数据：角色统计库 `dungeon_stat.v3.db` 的 `DungeonInfo.force`（门派编号）与战斗日志 `.jcl` 的心法 ID，登录/切心法时都在更新却没人读。

**Approach:** 启动时及 `dungeon_stat.v3.db` 变化（登录/切心法心跳）时自动同步：`force → 门派 → 心法`；单心法门派直接定，双心法门派取该角色最新 `.jcl` 行的心法 ID。只预填 `characters.school`，`school_confirmed` 保持 0，不动已确认或已有值的行。

成功信号：真机 3 个角色自动带出心法（叶无念→北傲诀、陆瑾叶→焚影圣诀、素霏→幽罗引）。

## Boundaries & Constraints

**Always:**
- 只写 `characters.school`；SQL 条件写死 `school_confirmed = 0 AND (school IS NULL OR school = '')`。
- 写入值必须在 `XINFA_LIST` 内；force 不认识或双心法且无日志 → 不写、不猜。
- 游戏目录只读：统计库走既有复制再读；`.jcl` 只读头 256KB（单文件最大 60MB，全机 4.3GB）。
- 运行时零网络；不引新依赖（`iconv-lite` 已有）。

**Never:**
- 不置 `school_confirmed = 1`，不覆盖已确认角色。
- 不按角色名/区服猜门派，不改表结构、不加迁移。
- 不动 E02-S6 确认弹框与 `inferSchoolFor()` 桩及其测试；不解析 `.jx3dat`。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| E02-S11 | FORCE_SINGLE | force=23(霸刀)，未确认、school 空 | school='北傲诀'，confirmed 仍 0 | 无错误 |
| E02-S11 | FORCE_DUAL_JCL | force=10(明教)+最新 .jcl 该 guid 行 xinfa=10242 | school='焚影圣诀' | 无错误 |
| E02-S11 | DUAL_NO_JCL | force=10，无 .jcl | 不写，保持空 | 无错误 |
| E02-S11 | UNKNOWN_FORCE | force=999 | 不写 | 无错误 |
| E02-S11 | CONFIRMED_KEEP | confirmed=1 或 school 已有值 | 原值不变 | 无错误 |
| E02-S11 | JCL_TRUNCATED | 头 256KB 无该 guid 行 | 不写 | 无错误 |

</frozen-after-approval>

## Code Map

- `src/main/services/character-presence.ts` — `presenceDbPath(dataDir)`、`readPresence(dbFile)` → `PresenceRow{guid,name,server,force,time}`；`plainName` 去区服。
- `src/main/services/character-school.ts:20-29,38-55,78-98` — `listUnconfirmedCharacters`/`setCharacterSchool`/`inferSchoolFor` 桩（**不改**）。
- `src/main/services/chatlog-ledger.ts:371-392` — `upsertCharacter` 建行 `role_dir='<guid>@zhcn_hd'`；对角色用 `role_dir`，兜底 `name+server`。
- `src/main/index.ts:123-145,161-168` — `startChatlogIngest` 挂点与退出顺序。
- `src/shared/xinfa.ts` — `XINFA_LIST` 30 条（缺 10756 山海心诀/10786 周天功/10821 幽罗引）。
- `src/renderer/utils/school-style.ts` — `STYLES` 缺 `段氏`、`无相楼`。
- `src/renderer/assets/xinfa/` + `scripts/fetch-xinfa-icons.mjs` — 补 3 图（`img.jx3box.com/image/xf/<id>.png` 已验 200）。
- `tests/character-school.test.ts` — 现断言 `XINFA_LIST` 长 30 → 33。

**真机实测（注释写明出处）：** force→门派：0 无相楼(幽罗引) /1 少林 /2 万花 /3 天策 /4 纯阳 /5 七秀 /6 五毒 /7 唐门 /8 藏剑 /9 丐帮 /10 明教 /21 苍云 /22 长歌 /23 霸刀 /24 蓬莱 /25 凌雪 /211 衍天 /212 药宗 /213 刀宗 /214 万灵山庄 /215 段氏。`.jcl` 行：`{536986238,"叶无念·梦江南",23,10464,22549,[8]="432345564259376294"}`（名字,force,心法ID,装备分,guid）；路径 `<dataDir>/<guid>@zhcn_hd/userdata/combat_logs/*.jcl`，GBK，自己那行在头几行。

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/xinfa.ts` -- 补 3 心法 + `FORCE_SCHOOL` 表 + `xinfaCandidatesByForce(force)` -- 主/渲染同源
- [x] `src/main/services/character-school-infer.ts` -- 纯函数 `inferXinfaFromForce`、`readXinfaFromCombatLog(dataDir,guid)`（头 256KB，按时间倒序首个匹配）-- 可单测
- [x] `src/main/services/character-school-sync.ts` -- `syncSchoolsFromPresence(db,dataDir)` + `startSchoolSync({dataDir,getDb,onChanged})` 5s 轮询 mtime -- 登录/切心法即触发
- [x] `src/main/index.ts` -- 起停挂 sync，changed 走 `notifyLedgerChanged` -- 与 chatlogIngest 同生命周期
- [x] `src/renderer/assets/xinfa/*.png`、`scripts/fetch-xinfa-icons.mjs`、`README.md`、`school-style.ts` -- 3 图标 + 2 门派色
- [x] `tests/character-school.test.ts`、`tests/character-school-infer.test.ts` -- 矩阵 6 条与 force 表 -- 钉住不覆盖

**Acceptance Criteria:**
- E02-S11: WHEN 启动或 `dungeon_stat.v3.db` mtime 变化, the system shall 5s 内为未确认且心法为空的角色预填可确定心法并通知界面刷新
- E02-S11: WHEN 角色 `school_confirmed = 1` 或 `school` 已有值, the system shall 不改其 `school`

## Implementation Notes

- 验证：`npm run type-check` 通过；`npx vitest run tests/character-school.test.ts tests/character-school-infer.test.ts` 20/20 通过；全量 `npm test` 41 文件 363 通过（2 skipped 为既有）。
- 矩阵审计：FORCE_SINGLE / FORCE_DUAL_JCL / DUAL_NO_JCL / UNKNOWN_FORCE / CONFIRMED_KEEP / JCL_TRUNCATED 六条各有已跑通过的测试（character-school-infer.test.ts）。
- 真机实测（`G:\...\my#data` 只读）：8 条在场记录全部推出心法，其中本账号 3 角色为 叶无念→北傲诀、陆瑾叶→焚影圣诀、素霏→幽罗引，`school_confirmed` 均为 0。
- 附带修复（本轮用户追加）：按背包货币栏截图重新裁剪 `src/renderer/assets/currency/jinzhuan.png`（斜放金条）与 `yuanbao.png`（船形金锭），48×48 透明底，48×48 原魔盒 94/95 与游戏内不符；`GoldText.vue` 注释同步更新。
- 环境：真机 `better-sqlite3` 自带 prebuild，`npm install --ignore-scripts` 即可跑测试（无 VS 构建工具，默认 install 会卡在 node-gyp）。

## Plan Change Log

## Review Triage Log

- 本轮无可用子代理，Quick 评审由主代理按检查方式完成；唯一发现：`npm install` 改动了 `package-lock.json`（version 0.3.0→0.3.1、补 hasInstallScript），与本改动无关，已 `git checkout` 还原。无代码缺陷。

## Design Notes

- force 是门派不是心法：12 个双心法门派 force 相同，故用 `.jcl` 心法 ID 作第二来源；都拿不到就留空交给 E02-S6 弹框。
- 只在 school 为空时预填：已有值可能是「记一笔」人工填的，不能覆盖。

## Verification

**Commands:**
- `npm run type-check` -- 无输出即通过
- `npx vitest run tests/character-school.test.ts tests/character-school-infer.test.ts` -- 全绿

**Manual checks (真机):**
- 新角色/删库后启动 → 角色页 3 角色带出心法与图标
- 用真机 `dungeon_stat.v3.db` 副本跑一次 sync 验证 3 角色结果