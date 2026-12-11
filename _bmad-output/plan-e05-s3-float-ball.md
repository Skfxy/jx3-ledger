---
title: 'E05-S3 悬浮球'
type: feature
ticket: 'epic-05-export-backup-floating'
created: '2026-12-11'
status: built
baseline_revision: 'eaa4b69'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'self'
lenses_ran: []
review_loop_iteration: 1
review_note: '本宿主无可派发的评审子 agent（create_agent 仅 OrganizerAgent），按 step-04 降级自评'
context:
  - doc/requirements.md
  - doc/architecture.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-05-export-backup-floating.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** FR-07, INV-2, INV-8, INV-11

**Problem:** 打本打到一半想知道"今天到目前赚了多少"，只能切出去把全屏游戏顶掉，回来还可能掉帧。账本做得再准，看不见也等于没有。

**Approach:** 一个 56×56 的透明小窗常驻在所有窗口之上、不抢焦点；单击显示/隐藏主窗口，右键出菜单，位置落盘。全屏下看不见时退回托盘 + 全局快捷键，不硬碰系统。

## Boundaries & Constraints

**Always:**
- INV-8：悬浮球 shall 显示在无边框全屏游戏之上，且点击它 shall not 让游戏失去焦点（`focusable: false`）。
- INV-2：不联网；球上的数字只来自主进程已有的汇总，不新增任何查询口径。
- INV-11：位置落盘、窗口移动全在主进程；渲染层只说"我点了"和"我拖到了哪"。
- 位置以 DIP 保存并在恢复时按当前显示器布局校正，屏幕换了也要能回来。

**Never:**
- 不做球内图表、贴边自动隐藏、多球、球上快捷记账（都不是 FR-07 要求的）。
- 不改主窗口的关闭即收进托盘、单实例、`will-navigate` 拦截等既有行为。
- 不在全屏不可见时反复重试或改系统设置——只降级并提示一次。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| FR-07 | HAPPY_PATH | 主窗口隐藏，单击球 | 主窗口显示并聚焦；再单击 → 隐藏，游戏焦点不丢 | 无错误 |
| FR-07 | DRAG_PERSIST | 拖动球到新位置后松手 | 500ms 后落盘；重启回到该位置 | 写盘失败只记日志，不弹窗 |
| FR-07 | MULTI_SCREEN | 拖到第二块屏（150% 缩放）后重启 | 位置与缩放换算正确，不出屏 | 无错误 |
| FR-07 | OFFSCREEN | 上次位置在已拔掉的副屏 | 落回主屏右下角，不消失 | 静默修正并落盘 |
| INV-8 | FULLSCREEN_VISIBLE | 无边框全屏游戏运行中 | 球仍可见、可拖，点击后游戏保持前台 | 不可见时提示可切降级 |
| FR-07 | MENU | 右键球 | 菜单：打开账本 / 设置 / 隐藏悬浮球 / 退出 | 无错误 |
| FR-07 | DISABLED | 设置页关掉悬浮球 | 球立即销毁，配置记 `enabled: false`；重开可恢复 | 无错误 |

</frozen-after-approval>

## Code Map

- `src/main/window.ts` 第 40 行 `createMainWindow`、第 112 行 `showMainWindow` —— 球的「单击切换」要复用这两个，别自己再建主窗口逻辑。
- `src/main/services/app-config.ts` 第 28 行 `emptyConfig`、第 68 行 `normalizeConfig`、第 145 行 `setGameDir`、第 181 行 `clearGameDir` —— 配置新增 `ui.floatBall`；注意 `setGameDir` / `clearGameDir` 是从零构造 `next`，不改的话会把悬浮球位置抹掉。
- `src/main/services/tray.ts` 第 80 行 `createTray`、第 59 行 `buildMenu` —— 球的右键菜单与托盘菜单风格一致；降级提示从托盘气泡出。
- `src/shared/constants.ts` `WINDOW_DEFAULT` —— 主窗口尺寸在这里，球不要复用。
- `src/main/ipc/window.ts` —— 窗口类通道都挂这里；新增 `FLOATBALL_*`。
- `src/preload/index.ts` 第 34 行 `api` —— 新增 `floatBall` 分组；`index.d.ts` 由 `typeof api` 自动带出。
- `src/renderer/router/index.ts` 第 7 行 `routes` —— 新增 `/float-ball`（`hidden: true`），复用 `index.html`。
- `src/renderer/views/SettingsView.vue` 第 360 行「启动与托盘」区块 —— 悬浮球开关放它下面，和自启同类。
- `tests/app-config.test.ts` —— 配置读写已有用例，新增字段的保留断言放这里。

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/types.ts` -- 加 `FloatBallConfig { enabled, x, y }` 与 `AppConfig.ui?` -- 位置与开关是用户级设置
- [x] `src/main/services/app-config.ts` -- `normalizeConfig` 解析 `ui.floatBall`（越界值退回默认）；`setGameDir` / `clearGameDir` 改为基于现有配置展开 -- 别让改游戏目录把球的位置抹了
- [x] `src/main/services/float-ball.ts` -- 创建 / 销毁球窗口、拖动落盘、单击切换、右键菜单、越界回位 -- 一个文件管完球的全部生命周期
- [x] `src/shared/ipc-channels.ts` + `src/main/ipc/window.ts` -- `FLOATBALL_GET` / `FLOATBALL_SET_ENABLED` / `FLOATBALL_MOVE` / `FLOATBALL_CLICK` / `FLOATBALL_MENU` -- 渲染层只说意图
- [x] `src/preload/index.ts` -- 暴露 `floatBall` 分组 -- 与其他分组同风格
- [x] `src/renderer/views/FloatBallView.vue` -- 56×56 球：拖动预览、松手提交、单击切换、右键弹菜单 -- 视觉与交互
- [x] `src/renderer/router/index.ts` -- 加 `/float-ball` 隐藏路由 -- 复用同一个 index.html
- [x] `src/renderer/views/SettingsView.vue` -- 「启动与托盘」下加悬浮球开关 + 快捷键说明 -- 用户入口与降级说明
- [x] `src/main/index.ts` -- 注册全局快捷键 `Ctrl+Alt+J` 显示 / 隐藏主窗口 -- 全屏不可见时的降级入口
- [x] `tests/float-ball.test.ts` -- 位置换算与越界钳制的纯函数测试 + 配置字段保留 -- 矩阵 7 行都要有落点

**Acceptance Criteria:**
- FR-07: WHEN 用户单击悬浮球，the system shall 显示或隐藏主窗口，且游戏窗口仍保持前台。
- FR-07: WHEN 用户拖动悬浮球松手，the system shall 在 500ms 内把位置写进配置，重启后回到原位。
- FR-07: WHEN 保存的位置落在当前不存在的显示器上，the system shall 把它钳制回主屏可见区域。
- FR-07: WHEN 用户在设置页关闭悬浮球，the system shall 立即销毁窗口且不再随启动创建。
- INV-8: WHEN 无边框全屏游戏运行时，the system shall 让悬浮球可见且点击它不使游戏失去激活状态；做不到时降级为托盘 + 快捷键并只提示一次。

## Implementation Notes

- `FloatBallView.vue` 的透明底没有用 scoped 样式去写 `html, body`：scoped 到不了根元素，写成全局又会把主窗口一起搞透明（两个窗口共用同一个 `index.html`）。改为进路由时用 JS 改一次 `documentElement/body` 的背景与 `margin`，离开时还原。
- `App.vue` 按路由名分流：`float-ball` 只渲染 `<router-view />`，其余仍走 `AppLayout`。不做这一步，球窗口会带着侧边栏和标题栏一起显示。
- 拖动松手后才发一次 `FLOATBALL_MOVE`，每帧只改 `transform`；位移阈值 4px 判单击，避免手抖弹窗。主进程对 `dx/dy` 做 `Number.isFinite` 校验，坏值直接返回当前状态而不移动。
- 全局快捷键注册失败（被占）只 `console.warn`，不弹窗：这是降级，不是错误。`will-quit` 里 `globalShortcut.unregisterAll()` + `flushFloatBall()`。
- `tests/float-ball.test.ts` 17 条：`clampToRect` 4 条（含屏比球小）、`clampToVisible` 4 条（副屏保留 / 拔屏回主屏 / 跨屏按球心归屏 / 空屏列表）、`defaultPosition` 2 条（含负坐标副屏）、配置读写 5 条、`setGameDir`/`clearGameDir` 不抹 `ui` 2 条。

## Plan Change Log

- 新增 `src/renderer/App.vue` 改动（不在原 Code Map 里）：原文件通体 `<AppLayout />`，球窗口会继承整套外壳，必须加路由分流。属实现必然，不改变 Intent 与 AC。

## Review Triage Log

| # | Severity | Finding | Action |
|---|----------|---------|--------|
| 1 | medium | 球窗口带侧边栏渲染（`App.vue` 全是 `AppLayout`） | fixed：`isFloatBall` 分流为裸 `<router-view />` |
| 2 | medium | scoped 样式写 `html, body` 不生效；写全局会污染主窗口 | fixed：改为进路由时 JS 改根节点样式，卸载还原 |
| 3 | low | `FLOATBALL_MOVE` 收到 `NaN` 会把窗口扔到屏外且点不回来 | fixed：主进程 `Number.isFinite` 校验后原样返回 |
| 4 | low | 跨屏缝隙的期望写错（测例假设球留在原地，实现会吸到球心所在屏） | fixed：实现行为合理，改测例为「整球吸到那块屏」 |

## Design Notes

**为什么位置存 DIP**：物理像素在 150% 缩放下会漂——1920 屏幕上存 300 的物理值，换到 4K 150% 就跑到别的位置。Electron 的 `setBounds` / `getBounds` 本身就是 DIP，直接用即可，只在拖动时把渲染层的 CSS 位移换成 DIP 再提交。

**拖动做法**：`pointerdown` 记起点 → `pointermove` 只改球自己的 `transform`（不调主进程，避免每帧一次 IPC 抖动）→ `pointerup` 把总位移一次性发给主进程 `setBounds` 并落盘。位移小于 4px 视为单击，避免"手抖一下就当拖过"。

**越界钳制**：`clampToVisible(bounds, displays)` 纯函数——先找点所在屏幕，找不到就用主屏，再把 x/y 钳到该屏工作区内。这个函数是矩阵里 OFFSCREEN / MULTI_SCREEN 两行的唯一实现处，必须单测。

**降级**：`setAlwaysOnTop(true, 'screen-saver')` + `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` 之后，Win11 优化全屏仍可能不显示。这种情况程序无法可靠自检（没有"我是否可见"的 API），所以做法是：第一次开启时在设置页与托盘各给一句"全屏里看不到就用 Ctrl+Alt+J"，不假装能探测。

## Verification

**Commands:**
- `npx vitest run tests/float-ball.test.ts tests/app-config.test.ts` -- 期望：全绿
- `npx vitest run` -- 期望：全量通过
- `npm run type-check` -- 期望：无输出错误
- `npm run build` -- 期望：构建成功

**Manual checks (if no CLI):**
- 真机：无边框全屏打一场，确认球可见、可拖、点击后游戏不丢焦点（这条只能真机验证，已写进真机清单）。
