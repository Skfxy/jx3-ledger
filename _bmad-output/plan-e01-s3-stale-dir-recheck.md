---
story: E01-S3
title: 启动静默复检与目录失效提示
status: built
risk: medium
route: full
route_source: auto
baseline_revision: 36012ad
context:
  - doc/requirements.md
  - doc/architecture.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-01-directory-and-pipeline.md
---

# E01-S3 · 启动静默复检与目录失效提示

## 范围变更（先记一笔）

看板原来的 E01-S3 叫「多目录管理与失效复检」。用户已把产品口径收成「仅支持单客户端，正式服（旗舰 / 无界），不含怀旧服」，**"多目录管理"这半边随之作废**，不再需要目录列表、条目增删、重复校验。本 story 只剩后半边：**目录失效的发现与提示**。

<frozen-after-approval>
1. 复检只 stat（root 与 dataDir 各一次），不遍历、不读文件、不解析，启动时不产生 IO 抖动。
2. 失效**不改配置、不清配置、不动数据库**：`gameDir` 原样保留，历史账本照常查看与导出。
3. 失效时界面出一条错误色横幅，文案说明"可能被改名、重装或移动硬盘没插"，并提供「重选目录」。
4. 「重选目录」落回 `/setup`，向导预填现有目录并立刻复检；保存即覆盖（单目录口径）。
5. 设置页状态标签三态：已配置 / 待诊断 / 目录已失效。
6. 空态文案要区分"没配目录""目录失效""配好了还没打过本"，不能都写"暂无数据"。
</frozen-after-approval>

## Code Map

| 文件 | 改动 |
| --- | --- |
| `src/main/services/game-dir.ts` | 新增 `isGameDirAlive({root, dataDir?})`：两次 `isDirectory` |
| `src/main/services/app-config.ts` | `summarize(config, missing = false)`，`ConfigSummary.missing` 由调用方喂 |
| `src/shared/types.ts` | `ConfigSummary` 加 `missing: boolean` |
| `src/main/ipc/config.ts` | 新增 `currentSummary()`：读配置 + stat 复检一次，三个 handler 统一走它 |
| `src/renderer/layouts/AppLayout.vue` | 横幅加失效分支（错误色 + 重选目录） |
| `src/renderer/views/SetupWizardView.vue` | `onMounted` 预填现有目录并复检 |
| `src/renderer/views/SettingsView.vue` | 状态标签加"目录已失效" |
| `src/renderer/views/LedgerView.vue` | 空态文案按三态分支 |
| `tests/game-dir.test.ts` +3、`tests/app-config.test.ts` +2 | 复检与摘要语义 |

## Design Notes

**为什么复检放在 `config:get` 里而不是启动时单独跑一次。** 启动时跑一次只能覆盖"冷启动那一刻"，用户中途拔硬盘、游戏重装都感知不到；而把 stat 放在取摘要的路径上，启动、设置页刷新、保存后回读都天然复检，代价是两次 `isDirectory`（微秒级），比维护一个"启动快照 + 手动刷新"的状态机便宜得多。**仍然只 stat**，不违反"静默"。

**为什么失效不改 `valid`。** `valid` 是"上次五项校验的结论"，语义是"这目录像不像游戏目录"；目录被改名是"现在还在不在"，两件事。混在一起会让用户看到"已配置但校验失败"这种自相矛盾的状态，也会让恢复目录后需要重新跑一遍校验才能回到正常态。`missing` 每次现算，目录回来了自然消失。

**为什么不做定时轮询。** 没有 watcher 之前，轮询只是把"发现延迟"换成了后台常驻成本。等 E01-S6 接上 chokidar，失效由 watcher 的 error 事件兜底，比轮询准。

**失效不阻断任何路由。** 账本是本地库，跟游戏目录没关系；拦住用户反而挡住他查看和导出。横幅 + 文案说明即可。

## Tasks & Acceptance

- [x] `isGameDirAlive` 只 stat，root 或 dataDir 任一不在即失效
- [x] 摘要带 `missing`，未配置时恒为 false（不凭空报警）
- [x] 横幅错误色分支 + 「重选目录」
- [x] 向导预填现有目录，兼作重选入口
- [x] 设置页状态三态、账本空态三态
- [x] 失效不写配置、不碰数据库

## Verification

- `npm test` 39 passed（app-config 14、game-dir 14、others 11）
- `npm run type-check` / `npm run lint` / `npm run build` 通过
- 真机待验：改名游戏目录后重启，应见错误横幅、账本仍可打开、重选后横幅消失

## Review Triage Log

Pass 1（自审，无 reviewer subagent 可用）：

| # | finding | verdict | route | evidence |
| --- | --- | --- | --- | --- |
| 1 | 复检若写配置，会把 `valid` 污染成"目录是否在线" | accepted | 改实现 | `missing` 现算，配置零写入 |
| 2 | 未配置时若也 stat，会得到 missing=true 的假警 | accepted | 改实现 | `configured && missing`，并有单测锁 |
| 3 | 向导作为重选入口时若空着，用户得重选一遍才知道原目录错在哪 | accepted | 改实现 | `onMounted` 预填 + 立即复检，失效目录直接标红 |
| 4 | 失效是否该强制跳 `/setup` | rejected | — | 会挡住历史账本查看，违反验收项"历史账本不受影响" |
| 5 | 是否加定时轮询 | rejected | 后置 | 等 E01-S6 watcher 的 error 事件，避免常驻成本 |
