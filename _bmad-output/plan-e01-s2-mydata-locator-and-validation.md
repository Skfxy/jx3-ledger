---
title: 'E01-S2 MY#DATA 定位器与五项校验'
type: feature
ticket: ''
created: '2026-12-07'
status: built
baseline_revision: 'd152f5eac45cdcd527cd803db5c07146f36dd531'
route: full
route_source: auto
risk: high
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context:
  - doc/requirements.md
  - doc/architecture.md
  - doc/data-format.md
  - AGENTS.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** CAP-1、FR-00、KR-2.3

**Problem:** 现在用户选了目录就直接存下来，工具并不知道那是不是剑三、也不知道茗伊数据在哪。玩家选错一层（`interface`、`bin`、`MY#DATA` 都有人选）时没有任何反馈，后面采集只会静默空转。

**Approach:** 新增只读的目录检查器：在所选目录上下 2 层内定位 `MY#DATA`，跑五项校验（3 硬 2 软），把"定位到哪、几个角色、几个记录、哪项没过"交给向导回显；硬性失败不许保存，软性失败允许保存但标"待诊断"。

## Boundaries & Constraints

**Always:** 对游戏目录**只读**——只 `stat` / `readdir` / 读文件，绝不写入、改名、删除；不跨盘搜索、不从注册表或快捷方式推断、不自动采用探测结果；所有检察项都要能用假目录树在单测里复现。

**Never:** 环境检测报告与导出（E01-S4）、启动静默复检与失效横幅（E01-S3）、真实 `.jx3dat` 解析与归一化（E01-S6）、`luadata` 依赖、任何 watcher（E01-S5）。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| CAP-1 | 选中 `bin` 层 | `D:\游戏\剑网3\bin` 下有 `zhcn_hd\interface\MY#DATA\角色\userdata\gkp\*.jx3dat` | 定位到该 `MY#DATA`，回显角色数 N 与记录数 M | 无错误 |
| CAP-1 | 选中 `interface` 层 | 用户直接选 `...\zhcn_hd\interface` | 向上纠错命中同一个 `MY#DATA` | 无错误 |
| CAP-1 | 选无关目录 | `D:\电影`，两层内无 `MY#DATA` | 硬性失败，提示"这里不是剑网三的游戏目录，请选择包含 bin 的那一层" | 不写入配置，向导保留重选 |
| CAP-1 | 新装插件无历史 | `MY#DATA\角色\userdata\gkp` 为空目录 | 硬性三项通过、软性失败，允许保存且 `valid=false` | 提示"找到数据目录但还没有可解析的记录" |
| CAP-1 | 目录不可读 | 无权限或路径已不存在 | 硬性失败并给出原因，进程不崩 | 捕获 EACCES / ENOENT |

</frozen-after-approval>

## Code Map

- `src/main/services/app-config.ts` — `addGameDir()` 已存在，需接受 `dataDir` 与 `valid`，`checkedAt` 已有
- `src/main/ipc/config.ts` — 已有 `config:get / pick-directory / save-game-dir`；保存前要在这里复检，不能信渲染层传来的结论
- `src/shared/constants.ts` — `MY_DATA_DIR_NAME='MY#DATA'`、`GKP_SUBDIR='userdata/gkp'`、`GKP_ARCHIVE_SUFFIX` 直接复用，别新造字面量
- `src/renderer/views/SetupWizardView.vue` — 选完目录后要显示检查结果，硬性失败禁用"保存"
- `src/renderer/views/SettingsView.vue` — 目录表已有"状态"列（`valid` → 已配置 / 待诊断），补一列定位到的 `dataDir`
- `tests/app-config.test.ts` — 假目录树用 `mkdtempSync` 的写法可直接复用
- `node_modules` — `luadata` / `chokidar` **未安装**；GBK 走 Node 内置 `TextDecoder('gbk')`（已实测可用），不新增依赖

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/types.ts` -- 补 `CheckLevel`、`GameDirCheck`、`GameDirInspection` -- 主/渲染共用同一份结论
- [x] `src/main/services/game-dir.ts`（新） -- `locateMyData(root)`：候选形态优先，命不中再对"所选目录 + 上 2 层"做深度 ≤2、预算 300 目录的兜底遍历；`inspectGameDir(root)`：五项校验 + 计数 -- 纯 node，不依赖 electron
- [x] `src/main/services/app-config.ts` -- `addGameDir` 接收 `dataDir`、`valid`，写入 `checkedAt` -- 配置里留下"定位到哪、查过没有"
- [x] `src/shared/ipc-channels.ts` + `src/preload/index.ts` -- 新增 `config:inspect-dir`，暴露 `inspectDir(path)` -- 白名单
- [x] `src/main/ipc/config.ts` -- 新增 inspect handler；`save-game-dir` 内部重新 `inspectGameDir`，硬性失败返回 `VALIDATION_FAILED` -- 不信渲染层的结论
- [x] `src/renderer/stores/app.ts` -- 增加 `inspectDir()` -- 状态单一来源
- [x] `src/renderer/views/SetupWizardView.vue` -- 选目录后自动检查、逐项列出五项结论；硬性失败禁用保存，软性失败按钮改文案 -- 用户能看懂错在哪
- [x] `src/renderer/views/SettingsView.vue` -- 目录表增加"MY#DATA"列 -- 配完能核对
- [x] `tests/game-dir.test.ts`（新） -- 假目录树覆盖矩阵 5 行（bin / interface / MY#DATA 自身 / 无关目录 / 空 gkp / 不存在 / 空文件 / 只读性） -- 无游戏也能验证

**Acceptance Criteria:**
- CAP-1: WHEN 用户选中 `bin` 或 `interface` 层, the system shall 自动纠正到 `MY#DATA` 并回显"已定位到 …，找到 N 个角色、M 个金团记录"
- CAP-1: WHEN 五项校验中任一硬性项失败, the system shall 拒绝保存并逐项说明原因
- CAP-1: WHEN 只有软性项失败, the system shall 允许保存并把该目录标记为"待诊断"
- CAP-1: WHEN 检查过程中, the system shall 不对游戏目录产生任何写入（测试用前后 mtime 比对）

## Implementation Notes

- 无编码 subagent 可用，按计划直接实现；新增 `game-dir.ts` + `tests/game-dir.test.ts`，改 8 个文件。
- GBK 用 Node 内置 `TextDecoder('gbk')`，**没有**引入 `luadata` / `iconv-lite` 直接依赖；真解析留给 E01-S6。
- 自审发现两处计数/性能口径问题并修掉：`current.gkp.jx3dat` 不再计入"金团记录"（只当可读样本）；超 8MB 的文件不整读进内存做嗅探。
- 保存路径上主进程**重跑**一次检查，渲染层传来的"通过"不作数。
- 假目录树的"无关目录/不存在"用例特意多套一层，避免"向上两层"探到系统临时目录里的其它测试数据。

## Plan Change Log

## Review Triage Log

Pass 1（自审；无独立 reviewer subagent 可用，按 quick lens 检查项自查）：high 0 / medium 0 / low 2 / false 0 / maybe-false 0

| 位置 | 结论 | 路由 | 证据 |
|---|---|---|---|
| `game-dir.ts` `recordCount` | low | patch | 把 `current.gkp.jx3dat` 也计进"金团记录"，回显的场次数会多一；已改为只数归档 |
| `game-dir.ts` `looksLikeLuaTable` | low | patch | 整读任意大小的 `.jx3dat`，遇到异常大文件会把内存和耗时一起放大；已加 8MB 上限并先 `stat` |

Patch 已应用，复跑 31 个测试 + `type-check` + `lint` 全绿。

## Design Notes

**为什么先按"候选路径"再兜底遍历**：常见形态是确定的（`bin\zhcn_hd\interface\MY#DATA`、`bin\zhcn\interface\MY#DATA`、`interface\MY#DATA`、直接 `MY#DATA`），先按候选顺序命中就能覆盖 99% 的情况且零成本；命不中再对"所选目录 + 上 2 层"做深度 ≤3 的遍历兜底，且只列目录、不跨盘。

**解析只做"像不像"，不做真解析**：S2 的软性项只需要证明"这个文件能读、是 GBK 的 Lua 表"，判据是 GBK 解码成功且正文含 `return`/`GKP_`。真正的字段解析与归一化是 E01-S6，那时才引入 `luadata`，现在引入等于把 S6 的坑提前踩一遍。

**`valid` 的语义到此收紧**：S1 里 `valid=true` 只是"用户配过"。从 S2 起 `valid` = 五项全过；软性失败仍可保存但 `valid=false`，设置页显示"待诊断"。

## Verification

**Commands:**
- `npm run test -- tests/game-dir.test.ts tests/app-config.test.ts` -- expected: 全绿
- `npm run type-check` -- expected: 无错误
- `npm run lint` -- expected: 无错误
