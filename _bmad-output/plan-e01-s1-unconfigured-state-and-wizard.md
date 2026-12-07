---
title: 'E01-S1 未配置状态与配置向导'
type: feature
ticket: ''
created: '2026-12-07'
status: built
baseline_revision: '3d8391e681c8c8c7884cc3b011d28a96624b8b95'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: []
review_loop_iteration: 0
context:
  - doc/requirements.md
  - doc/architecture.md
  - AGENTS.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** CAP-1、FR-00、KR-2.3、INV-11

**Problem:** 现在没有任何"游戏目录配置"的概念：每次启动无条件建库、采集层没有开关、向导页是空壳。用户第一次打开看不到该做什么，违反 FR-00 的"未配置前采集层一点都不跑"。

**Approach:** 引入 `config.json` 配置层（`gameDirs` 数组）与"已配置/未配置"判定；主进程按判定决定是否创建数据库；渲染侧首次启动强制进向导、可取消、取消后主界面常驻横幅。

## Boundaries & Constraints

**Always:** INV-11（渲染层不碰文件与数据库，只走 preload 白名单 IPC）；路径只存于 `config.json`，不硬编码、不探测、不猜；未配置时绝不创建数据库文件。

**Never:** MY#DATA 定位与五项校验（E01-S2）、启动静默复检与失效横幅（E01-S3）、环境检测报告（E01-S4）、任何 watcher（E01-S5）；不写游戏目录；不发网络请求。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| CAP-1 | 无 config.json | 文件不存在 | 视为未配置，不写文件 | 不抛错，返回空配置 |
| CAP-1 | 配置文件损坏 | 非法 JSON / 结构不符 | 视为未配置 | 记 warning 并保留原文件，不覆盖 |
| CAP-1 | 保存合法目录 | `{root,label}` | 写入 `config.json`，返回已配置摘要 | root 为空或重复 → 拒绝并说明 |
| CAP-1 | 未配置启动 | `gameDirs` 为空 | 不创建 `.db` 文件，DB 状态为"未创建" | 界面提示而非报错 |
| CAP-1 | 未配置但有历史库 | `.db` 已存在 | 只读打开，历史可看，不跑迁移 | 打开失败降级为错误状态，不白屏 |

</frozen-after-approval>

## Code Map

- `src/shared/types.ts` — `GameDir` 已有 `valid/checkedAt`，补 `AppConfig`、`ConfigSummary`；`DatabaseStatus` 需能表达"未配置未创建"
- `src/shared/ipc-channels.ts` — 现有 `app:*`/`window:*`，新增 `config:*` 频道并保持"域:动作"格式
- `src/main/database/connect.ts` — `connectDatabase()` 已 node 可测；加"文件必须已存在"选项，避免创建
- `src/main/database/runtime.ts` — 现为无条件 `initDatabase()` 单例；改为按配置判定，保留失败不抛出的降级
- `src/main/index.ts` — 现顺序 `registerIpc → createMainWindow → initDatabase`，改为先读配置再决定建库
- `src/preload/index.ts` — 暴露 `config.get/pickDirectory/saveGameDir`，不暴露 invoke 万能口
- `src/renderer/stores/app.ts` — `collectorState` 现硬编码 `unconfigured`，改由配置摘要驱动
- `src/renderer/router/index.ts` — 加全局守卫做首次启动拦截
- `src/renderer/layouts/AppLayout.vue` — 已有 `collectorLabel`，横幅挂在 header 下方
- `src/renderer/views/SetupWizardView.vue` — 现为 `PageShell` 占位，替换为向导表单
- `tests/database.test.ts` — 建临时库的既有写法可直接复用

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/types.ts` -- 补 `AppConfig`（`version` + `gameDirs`）、`ConfigSummary`（`configured`、`gameDirs`、`collectorState`）、`DatabaseStatus.state` -- 一处定义，主/渲染共用
- [x] `src/main/services/app-config.ts` -- 纯 node 模块：`readConfig(dir)`、`writeConfig(dir, cfg)`（临时文件 + rename 原子写）、`addGameDir(dir, {root,label})`、`summarize(cfg)`；目录由调用方传入以便单测 -- 不依赖 electron
- [x] `src/main/database/connect.ts` + `runtime.ts` -- 加 `existingOnly` 与只读打开；`initDatabase(configured)` 在未配置时走"存在则只读、不存在则 absent" -- 守住"未配置不建库"
- [x] `src/main/ipc/config.ts`（新）+ `ipc/index.ts` -- `config:get`、`config:pick-directory`（`dialog.showOpenDialog` 选目录）、`config:save-game-dir`；入参按不可信校验 -- 渲染层唯一的配置入口
- [x] `src/main/index.ts` -- 启动时先 `summarize(readConfig(...))` → `initDatabase` → 建窗口 -- 顺序决定"建不建库"
- [x] `src/preload/index.ts` -- 暴露 config 三方法 -- 白名单
- [x] `src/renderer/stores/app.ts` -- 增加 `config` 摘要、`loadConfig()`、`saveGameDir()`、`wizardCancelled`（仅本会话） -- 状态单一来源
- [x] `src/renderer/router/index.ts` -- `beforeEach`：未配置且未取消 → `/setup`；已配置进 `/setup` → `/ledger` -- 首次启动拦截
- [x] `src/renderer/views/SetupWizardView.vue` -- 选目录 → 回显路径 → 填标签（默认"正式服"）→ 保存；"暂不配置"取消回主界面 -- 向导可完成、可取消
- [x] `src/renderer/layouts/AppLayout.vue` -- 未配置时 main 区常驻横幅 + "去配置"按钮，setup 页自身不显示 -- 常驻引导
- [x] `src/renderer/views/SettingsView.vue` -- 展示配置状态与已配目录列表，替换"采集层未启动"占位 -- 设置页可见
- [x] `tests/app-config.test.ts`、`tests/database-gate.test.ts`（新） -- 覆盖 I/O 矩阵 5 行 -- 无 UI 也能验证

**Acceptance Criteria:**
- CAP-1: WHEN 清空 `config.json` 后启动, the system shall 落在 `/setup` 且 userData 下不出现 `.db` 文件
- CAP-1: WHEN 向导点"暂不配置", the system shall 进入账本页、顶部横幅显示"未配置游戏目录"、列表为空态且无报错
- CAP-1: WHEN 已保存至少一个目录后启动, the system shall 直接进 `/ledger`，不再进向导
- CAP-1: WHEN 保存目录成功, the system shall 立即刷新横幅与设置页，无需重启

## Implementation Notes

- 无编码 subagent 可用，按计划顺序直接实现；diff 共 19 个文件。
- 配置读写做成纯 node 模块，`electron` 只出现在 `ipc/config.ts`，单测用 `mkdtemp` 直接跑。
- 数据库从计划里的三态扩到四态（`ready` / `readonly` / `absent` / `error`）：未配置但库存在时必须是 `readonly`，否则界面会把"历史可读"误报成"不可用"。
- 自审收口两处：① 向导页自身不再显示"去配置"横幅，避免同一提示出现两次；② 保存前若旧 `config.json` 已解析不出来，先改名 `.bak` 再写——计划矩阵只覆盖了读，没覆盖"写会覆盖损坏文件"。

## Plan Change Log

## Review Triage Log

Pass 1（自审；无独立 reviewer subagent 可用，按 quick lens 的检查项自查）：high 0 / medium 0 / low 2 / false 0 / maybe-false 0

| 位置 | 结论 | 路由 | 证据 |
|---|---|---|---|
| `AppLayout.vue` banner | low | patch | 未配置时 `/setup` 页顶部仍挂"去配置"横幅，与向导本身重复；已限定 `route.name !== 'setup'` |
| `app-config.ts` `writeConfig` | low | patch | 旧 `config.json` 损坏时保存直接覆盖，用户手改的文件无声消失；已加 `.bak` 备份，并补一条测试 |

Patch 已应用，复跑 12 个测试 + `type-check` + `lint` 全绿。

## Design Notes

配置读写放在 `src/main/services/app-config.ts`，函数首参是 baseDir（`userData`），electron 只在 `ipc/config.ts` 里出现 —— 单测用 `mkdtemp` 直接跑，不 mock electron。

"已配置"的判定在 S1 只到"存在 root 非空的目录条目"；`valid` 暂置 `true` 并注明由 E01-S2 接管为五项校验结果，S3 接管启动复检。宁可先松后紧，也不在 S1 里预埋半套校验。

数据库三态：`ready`（正常打开且跑过迁移）、`absent`（未配置且文件不存在，不创建）、`error`（存在但打不开）。渲染侧只在 `error` 时飘红。

## Verification

**Commands:**
- `npm run test -- tests/app-config.test.ts tests/database-gate.test.ts` -- expected: 全绿
- `npm run type-check` -- expected: 无错误
- `npm run lint` -- expected: 无错误
