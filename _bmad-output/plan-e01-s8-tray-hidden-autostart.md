---
story: E01-S8
title: 托盘、静默启动与开机自启
type: feature
created: '2026-12-09'
status: in-review
baseline_revision: 6fec3d4bc99db6ab464ac913114fada0e7b4b498
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
context:
  - doc/requirements.md
  - doc/architecture.md
  - doc/plan.md
---

# E01-S8 · 托盘、静默启动与开机自启

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** FR-01（游戏启动时自动启动）、NFR-03（冷启动 < 3 秒）、KR-2.6

**Problem:** 现在关掉主窗口进程就直接退出，采集跟着停——"打完自动记账"只在窗口开着的时候成立，这等于把整个产品的卖点挂在"用户别忘了开它"上。

**Approach:** 常驻托盘承接"关窗不退出"，开机自启加 `--hidden` 承接"开机就静默在跑"，`tasklist` 轮询承接"游戏起来了要让人知道"。

## Boundaries & Constraints

**Always:**
- 自启状态一律用 `app.getLoginItemSettings()` 回读系统真实状态，不写本地标志位
- 关窗只 hide，退出只走托盘菜单；必须存在一条确定能结束进程的路径
- 轮询用 `execFile` 不阻塞主进程，间隔 5 秒；`tasklist` 失败不重试风暴
- 采集链路不动：INV-13（current 永不入库）与既有幂等逻辑不因本故事改变
- 渲染层只通过 preload 的具名方法拿状态

**Never:**
- 不做悬浮球（E05-S3）
- 托盘不做复杂统计，只放今日净收益与场次数
- 不引第三方依赖（托盘与自启都是 Electron 自带）
- 不改 macOS 的 `window-all-closed` 分支语义

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| FR-01 | 开启自启 | 设置页勾选 | `setLoginItemSettings({openAtLogin:true, path:execPath, args:['--hidden']})`，回读 `openAtLogin=true` | 失败返回 `ok:false` 并把原因显示在开关下方 |
| FR-01 | 关闭自启 | 设置页取消 | 同上 `openAtLogin:false`，回读为 false | 同上 |
| FR-01 | 静默启动 | argv 含 `--hidden` | 不创建可见主窗口，托盘可恢复 | 无 |
| FR-01 | 关窗 | 点标题栏 × | 窗口隐藏，进程、watcher、轮询继续 | 托盘创建失败时退回真退出并记日志 |
| FR-01 | 退出 | 托盘菜单「退出」 | `quitting=true` → `app.quit()` → `will-quit` 里 `collector.stop()` + `closeDatabase()` | 无 |
| FR-01 | 游戏启动 | 轮询命中 `JX3.exe` | 5 秒内托盘气泡「已检测到剑网三」 | `tasklist` 非零退出或超时按"未运行"处理，只记 debug |
| FR-01 | 开发模式 | `!app.isPackaged` | 开关禁用，文案「仅安装版可用」 | 不读写注册表 |
| NFR-03 | 冷启动 | 双击 exe | 主界面可交互 ≤ 3 秒；托盘、轮询、补偿都不挡首屏 | 无 |

</frozen-after-approval>

## Code Map

- `src/main/services/autostart.ts`（新）— `readLaunchState()` / `setLaunchAtLogin(enabled)`；`app.isPackaged` 守卫；set 与 get 必须传同一组 `path`/`args`，否则 Windows 读回恒为 false
- `src/main/services/game-process.ts`（新）— `parseTasklistOutput(stdout)`（纯函数）、`startGamePolling()` / `stopGamePolling()`；`execFile('tasklist', ['/FI','IMAGENAME eq JX3.exe','/NH'], { windowsHide:true })`
- `src/main/services/tray.ts`（新）— `createTray({ onQuit, onOpen })` / `refreshTraySummary()` / `destroyTray()`；菜单：`今日 净 +X · N 场`（禁用态纯文本）、打开账本、设置、退出；`tray.on('click')` 恢复窗口
- `src/main/window.ts` — `createMainWindow({ show })`；`close` 事件 `preventDefault()` + `hide()`（受 `isQuitting()` 控制）；新增 `showMainWindow()`
- `src/main/index.ts` — `shouldStartHidden(process.argv)`；`whenReady` 里 `createTray()` 与 `startGamePolling()`；`before-quit` 置退出标志；`window-all-closed` 非 macOS 不再 quit
- `src/main/ipc/window.ts` — `WINDOW_CLOSE` 从 `close()` 改 `hide()`
- `src/main/ipc/app.ts` — `APP_LAUNCH_GET` / `APP_LAUNCH_SET`
- `src/shared/ipc-channels.ts`、`src/shared/types.ts` — 通道常量、`LaunchSettings { supported, openAtLogin, reason? }`；新增 `NAV_GO = 'nav:go'`（主进程 → 渲染层，托盘菜单要能直接跳到账本/设置）
- `src/preload/index.ts` — `app.getLaunchSettings()` / `app.setLaunchAtLogin(enabled)` / `nav.onGo(handler)`（返回取消订阅）
- `src/renderer/App.vue` — 订阅 `nav.onGo` 并 `router.push(path)`，卸载时取消
- `src/renderer/stores/app.ts`、`src/renderer/views/SettingsView.vue` — 「启动与托盘」区块（放在「数据目录」之前）
- `src/main/services/ledger-store.ts` — 新增 `getTodaySummary(db, dayStartIso)`：`WHERE status != 'excluded' AND datetime(started_at) >= datetime(?)`（库里同时有 `+08:00` 与 `Z` 两种格式，字典序比较会错）
- `scripts/generate-icon.mjs` — 追加输出 `resources/tray.png`（32×32）
- `electron-builder.yml` — `extraResources: resources/tray.png → tray.png`（当前 `files` 只含 `out/**`，`resources/**` 并不进包）

## Tasks & Acceptance

**Execution:**
- [ ] `src/shared/types.ts` + `src/shared/ipc-channels.ts` + `src/preload/index.ts` — 先落类型、通道、桥方法
- [ ] `src/main/services/autostart.ts` — 自启读写与 `supported` 判定
- [ ] `src/main/services/game-process.ts` — 轮询与输出解析（解析抽成纯函数以便单测）
- [ ] `src/main/services/ledger-store.ts` — `getTodaySummary()`
- [ ] `src/main/services/tray.ts` — 托盘、菜单、气泡提示、摘要刷新（菜单「打开账本」「设置」走 `NAV_GO` 让渲染层跳路由）
- [ ] `src/main/window.ts` + `src/main/index.ts` + `src/main/ipc/window.ts` — 关窗改 hide、`--hidden`、生命周期
- [ ] `src/main/ipc/app.ts` — 自启 IPC
- [ ] `src/renderer/App.vue` — 接 `nav.onGo`
- [ ] `src/renderer/stores/app.ts` + `SettingsView.vue` — 开关与失败提示
- [ ] `scripts/generate-icon.mjs` + `electron-builder.yml` — 托盘图标产出与打包
- [ ] `tests/game-process.test.ts`（新）、`tests/ledger-store.test.ts`（补 `getTodaySummary`）— 边界用例
- [ ] 四项验证（type-check / lint / test / build），打包 `--dir` 后用 `npx electron` 冒烟：托盘能出现、关窗后进程仍在

**Acceptance Criteria:**
- FR-01: WHEN 用户开启开机自启, the system shall 以 `--hidden` 注册登录启动项，并在回读时如实显示已开启。
- FR-01: WHEN 应用以 `--hidden` 启动, the system shall 不显示主窗口且托盘图标可恢复窗口。
- FR-01: WHEN 用户关闭主窗口, the system shall 隐藏窗口而保持进程与采集运行。
- FR-01: WHEN 用户从托盘菜单选择退出, the system shall 结束进程并释放数据库连接。
- FR-01: WHEN `JX3.exe` 在工具运行期间启动, the system shall 在 5 秒内给出一次托盘提示。
- NFR-03: WHEN 冷启动, the system shall 使主界面在 3 秒内可交互，托盘与轮询不阻塞首屏。

## Implementation Notes

**实际做法与计划的两处偏离**

1. `shouldStartHidden` 与 `shouldHideOnClose` 从 `index.ts` / `window.ts` 抽成独立模块（`services/startup.ts`、`services/close-behavior.ts`）：主进程入口 import 了 electron，判定逻辑留在里面就只能手测。
2. 托盘金额文案抽到 `services/ledger-format.ts`，同一原因。`tray.ts` 只留 Electron 对象操作。

**审查后补的两处**

3. `collector` 增加 `onImported` 订阅，`index.ts` 注入 `notifyLedgerChanged()`：此前监听期间导入新场次，界面和托盘都不会更新。
4. `notifyLedgerChanged()` 内刷新托盘 tooltip，并在 `initDatabase` 后补一次——托盘先于数据库建立，那一刻还没有数字。

**托盘菜单的刷新方式**

没有用 `tray.setContextMenu()` —— 那样菜单只在创建时算一次，今日数字会永远停在启动那一刻。改成 `right-click` 时 `popUpContextMenu(buildMenu())`，每次右键现算。

**冒烟方法（可复现）**

```powershell
# 隐藏启动：托盘就绪日志出现，且没有可见主窗口
$p = Start-Process .\node_modules\electron\dist\electron.exe -ArgumentList '.','--hidden' -PassThru -RedirectStandardOutput $out
Start-Sleep 9; (Get-Process -Id $p.Id).MainWindowHandle   # 期望 0
# 关窗后仍在后台
(Get-Process -Id $p.Id).CloseMainWindow(); Start-Sleep 3; Get-Process -Id $p.Id   # 期望还活着，Handle 变 0
```

## Review Triage Log

第 1 轮（quick，2026-12-09）：2 findings，verdict `medium` 1 / `low` 1，全部 route `patch`，已修并重跑验证。

| # | 位置 | 问题 | 判定 | 路由 | 证据与处理 |
|---|---|---|---|---|---|
| 1 | `src/main/services/collector.ts` | 监听期间新场次入库后没有任何广播：账本页不刷新、托盘数字不动。S7 遗留，被本 story 的托盘摘要直接暴露 | medium | patch | 读 `collector.importArchive` 成功分支：只有 `console.info`，无 `notifyLedgerChanged`。加 `onImported` 订阅，`index.ts` 注入广播；刷新失败只记日志，不影响落库 |
| 2 | `src/main/services/tray.ts` | `refreshTraySummary()` 定义了却无人调用，属死代码；tooltip 永远停在应用名 | low | patch | 全仓搜索仅定义处命中。改为 `notifyLedgerChanged()` 内调用，并在 `initDatabase` 之后补一次（托盘先于库建立，那时还没有数字） |

已排除的疑点：

- 「`--hidden` 启动时仍创建隐藏窗口是否违背 FR-01」→ `false`。FR-01 的要求是"主窗口不弹出"，隐藏创建满足该要求，同时换来托盘点开秒开（NFR-03）；冒烟中 `MainWindowHandle = 0` 可证。
- 「退出时启动补偿仍在写库会报错」→ `maybe-false`，未采信。`backfillArchives` 是串行队列，`closeDatabase()` 后若再写会抛错，但该 Promise 已被调用方 `.catch` 接住并记日志，不会崩进程；退出瞬间发生概率低，暂不为此加锁。

## Design Notes

**为什么 `--hidden` 之外还要管单实例。** 自启拉起的是带 `--hidden` 的实例；用户随后双击图标会命中单实例锁。此时 `second-instance` 必须 show 窗口——它是"用户主动要看见"的唯一信号，不能因为 argv 里有 `--hidden` 就吞掉。

**退出通道必须先立住。** 关窗改 hide 之后，如果托盘因图标缺失而创建失败，用户会发现窗口关不掉、进程杀不死。所以 `createTray()` 返回失败时立刻把关窗行为退回 `app.quit()`，并写一条日志——宁可丢常驻，也不能让程序变成僵尸。

**自启状态不落本地。** 注册表被安全软件清理、用户手动删掉启动项，这些都会让本地标志位变成谎言。设置页每次打开都 `getLoginItemSettings()` 现读。

**开发模式直说不可用。** dev 下 `process.execPath` 是 `electron.exe`，注册进去等于"开机启动一个空 Electron"，所以 `supported=false` 时开关一律禁用。

**托盘摘要走现算。** 菜单展开时重算一次今日净收益与场次，不缓存：用户刚打完一场，展开菜单就该是新数字。日期边界由主进程按本地时区算出当天 00:00 的 ISO 串传入，不在 SQL 里用 `date('now','localtime')`——那会把解析函数和比较逻辑混在一层，测试里也没法固定时间。

**库没就绪时托盘照样能用。** 未配置或库错误时首项显示 `未配置 · 去设置看看`，仍然可以打开窗口和退出——托盘是保命通道，不能依赖数据库状态。

## Verification

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run type-check` | 通过 |
| 静态检查 | `npm run lint` | 通过，0 warning |
| 单元测试 | `npm test` | **132 passed / 17 files**（S7 基线 101，新增 31） |
| 构建 | `npm run build` | 通过 |
| 打包 | `npx electron-builder --win --dir` | 通过；`release/win-unpacked/resources/tray.png` 883 B 存在 |

**冒烟结果（本机无 JX3 环境，能验的都验了）**

| 场景 | dev 版 | 打包版 |
| --- | --- | --- |
| `--hidden` 启动 | 日志 `[tray] 托盘已就绪`，`MainWindowHandle = 0` | 进程存活、Handle = 0、日志无新增错误 |
| 普通启动 | Handle 非 0，标题「剑网三副本账本」 | 同左 |
| 关窗 | 进程存活、Handle 归 0（hide 生效） | 同左 |

**矩阵覆盖对照**

| 行 | 覆盖 |
| --- | --- |
| 开启 / 关闭自启、开发模式禁用 | `tests/autostart.test.ts`（7 条，electron 被替身） |
| `--hidden` 判定 | `tests/startup.test.ts`（4 条） |
| 关窗 hide / quitting 放行 / 托盘失败退回退出 | `tests/close-behavior.test.ts`（4 条） |
| 游戏启动检测 | `tests/game-process.test.ts`（5 条）+ `tests/ledger-format.test.ts`（8 条，菜单文案） |
| 今日汇总口径 | `tests/ledger-store.test.ts` `getTodaySummary`（3 条，含 `+08:00` 与 `Z` 混排） |

**未自动化、需真机或手工确认的**：托盘菜单「退出」的完整链路（`markQuitting → app.quit → will-quit` 释放数据库）无法在无 GUI 自动化下点击；开机自启注册与 `JX3.exe` 检测需安装版 + 游戏环境。两项随下一轮真机复测一起做。
