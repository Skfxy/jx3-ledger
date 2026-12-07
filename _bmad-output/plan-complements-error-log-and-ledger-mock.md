---
title: 补充改动：错误日志 + 账本示例数据
status: built
risk: low
route: auto
baseline_revision: 3ef72de
---

# 补充改动（非 story）

用户提出的两条现场需求，先做掉再继续 E01-S6。

## ① 错误日志

**需求原话**："如果某个步骤执行失败，程序需要支持生成错误日志，并告知用户路径，方便用户给我日志。"

**做法**

- 主进程 `src/main/services/logger.ts`：按天写 `%APPDATA%\jx3-ledger\logs\error-YYYY-MM-DD.log`，块格式为「时间 + 位置 + 消息 + 堆栈 + 附加 JSON」，保留 14 天，`initLogger` 时清过期文件。
- 采集点：主进程 `uncaughtException` / `unhandledRejection`、渲染层 `app.config.errorHandler` / `window.error` / `unhandledrejection`（经 `log:report` 上报）、监听中断、报告生成失败、配置写入失败。
- 界面：设置页新增「错误日志」区块 —— 目录路径、最近 5 个文件（名字 / 大小 / 时间）、打开文件夹、复制路径。
- 失败提示带路径：报告生成失败时 `error` 字符串里直接拼「错误日志：<path>」，用户不用去翻设置。

**不做**：不做滚动聚合、不做日志上传、不记录正常流程（那是 console 的事，写盘只留错误）。

## ② 账本示例数据

**需求原话**："现在在账本中加入几条mock数据，我看看效果，我们先调试一下数据排布和icon。"

**做法**

- `src/renderer/mocks/ledger-mock.ts`：8 条硬编码场次，覆盖多角色 / 多门派 / 多副本 / 三种状态（已确认 / 草稿 / 已排除）/ 两种来源（自动 / 手动）/ 净额为负 / 净额为 0。
- `src/renderer/utils/school-style.ts`：门派 → 一个字 + 一个颜色，供角色名前的圆点使用；两字门派取首字，未知门派灰底问号。
- `LedgerView`：工具栏（搜索 / 角色筛选 / 状态筛选）+ 汇总条（场次 / 总收入 / 总支出 / 总净额）+ 表格（时间 / 角色+门派点 / 副本+难度 / 人数 / 收入 / 支出 / 净额 / 状态 / 来源 / 操作图标）。
- 金额万以上折「万」，表格数字统一 `tabular-nums`，净额正绿负红、0 灰。
- 页面上有「示例数据」标签和「看空态」切换，未配置目录时点空态仍显示原来的三种空态文案。

**退出条件（写进代码注释）**：M2 接上真实入库后，删掉 `src/renderer/mocks/` 与 `showMock` 开关即可，其余布局与样式直接复用。

## ③ 门派心法图标（替换文字圆点）

用户要求："用门派心法 icon 图标替换文字"。

- 来源：`https://www.jx3box.com/app/design/icon`（魔盒图标库），直链 `https://img.jx3box.com/image/xf/<心法ID>.png`（48×48 PNG）。
- 收录 19 个门派 30 个心法的图标，落在 `src/renderer/assets/xinfa/<id>.png`（共 194 KB），由 `scripts/fetch-xinfa-icons.mjs` 可重跑。
- `src/renderer/utils/xinfa-icons.ts`：心法名 → ID → 本地 URL，构建期 `import.meta.glob` 打包，运行时零请求（INV-2）。
- 未收录的心法（万灵山庄·山海心诀、段氏·周天功）退回「门派首字 + 门派色」圆点，不猜 ID。
- 列表角色列：26px 图标（圆角 4px）+ 角色名，副行改为「区服 · 心法」。
- 版权：归西山居；仅本地展示，随安装包分发，不单独再分发素材，授权挂 PRD OQ-11。

## Verification

- `npm test` 54 passed（新增 logger 5 条：正常写入 / 非 Error 对象 / 未初始化不抛 / listLogs 排序 / 14 天清理）
- `npm run type-check` / `npm run lint` / `npm run build` 通过
- 真机待验：账本页 8 条示例数据的列宽、门派圆点、净额配色；设置页错误日志区块能打开目录
