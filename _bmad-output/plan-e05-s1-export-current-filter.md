---
title: 'E05-S1 导出当前筛选'
type: feature
ticket: 'epic-05-export-backup-floating'
created: '2026-12-11'
status: built
baseline_revision: '60942e6'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: []
review_loop_iteration: 0
context:
  - doc/requirements.md
  - doc/architecture.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-05-export-backup-floating.md
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Traces:** FR-06, INV-2, INV-5, INV-11, INV-14, KR-3.2

**Problem:** 现在账本只能在屏幕上读。想发群里、想在 Excel 里二次算、想留一份给不开工具的人，都只能截图；而截图里没有合计行，别人也没法验证数字。

**Approach:** 在账本工具栏加一个「导出」，三种格式（CSV / Excel / 图片）都从**当前筛选与当前排序**的结果直接出，用与列表同一个查询入口取数（INV-5），不另写一套统计。

## Boundaries & Constraints

**Always:**
- INV-5：导出取数必须复用 `buildWhere` + `orderClause`，与列表同一句 WHERE、同一句 ORDER BY。
- INV-11：写盘只在主进程；渲染层只说"要什么格式"，不碰文件路径与文件系统。
- INV-2：运行时零联网——xlsx 生成用本地依赖，禁止任何在线转换或字体/图片外链。
- INV-14：金额展示与导出统一两位小数，合计行用 0.01 容差对齐。
- 导出行数 = 当前筛选命中的全部行，不是当前页；分页只影响屏幕。

**Never:**
- 不做定时自动导出、不导出到游戏目录、不做 PDF（E05-S1 范围外）。
- 不改列表筛选、排序、分页的既有语义；不改 `queryRaids` 的返回结构。
- 不把导出做成"另一个统计页"：不新增任何聚合口径。

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| FR-06 | HAPPY_PATH | 筛选「2026-11 + 角色 A」+ 当前排序 | 导出文件行数 = 该筛选命中行数，顺序与屏幕一致 | 无错误 |
| FR-06 | EMPTY_RESULT | 筛选命中 0 行 | 不写文件，界面提示「当前筛选没有可导出的账」 | 不生成空文件 |
| INV-5 | AGGREGATE_MATCH | 同一筛选条件 | 导出末行合计 = `queryRaids` 的 aggregates（容差 0.01） | 无错误 |
| FR-06 | TEXT_ESCAPE | 副本名含逗号、引号或换行 | CSV 按 RFC 4180 加引号并转义，Excel/图片正常显示原文 | 无错误 |
| INV-14 | DECIMAL_FORMAT | 任意含小数的金额 | CSV 与 Excel 均为两位小数；图片显示两位小数 | 无错误 |
| FR-06 | LARGE_RESULT | 命中 500 行，导出图片 | 图片超过 300 行时拒绝出图并提示改用 Excel | 明确提示，不静默截断 |

</frozen-after-approval>

## Code Map

- `src/main/services/ledger-query.ts` 第 43 行 `COUNTED_RAID_SQL`、第 73 行 `buildWhere`、第 125 行 `orderClause` —— 导出必须复用这三个，行查询照抄第 169 行起的 SELECT 字段（去掉 `LIMIT/OFFSET`）。
- `src/main/ipc/ledger.ts` 第 48 行 `registerLedgerIpc` —— 新增通道挂这里，与 `LEDGER_QUERY` 同风格；`readRange` / `normalize` 已在 query 内处理，不要重复清洗。
- `src/shared/ipc-channels.ts` —— 通道名集中在这里，新增 `LEDGER_EXPORT`。
- `src/preload/index.ts` 第 63 行 `ledger` 与 `src/preload/index.d.ts` —— 加 `export(request)`；返回 `{ ok, path?, cancelled?, error? }`，不返回目录句柄。
- `src/renderer/views/LedgerView.vue` 第 533 行 `.toolbar`、第 610 行 spacer 之后 —— 「导出」按钮放这里；`filter` 与 `sort` 的当前值即导出参数。工具栏已有 `el-button size="small"` 样式可复用。
- `src/renderer/views/LedgerView.vue` 第 645 行 `.stats` —— 导出合计与这里显示的数字同源，别另算。
- `package.json` —— 新增依赖 `exceljs`（构建期安装，运行期本地调用）。
- `tests/ledger-query.test.ts`、`tests/statistics-consistency.test.ts` —— `makeDb` / `addCharacter` / `addRaid` 三件套可复用。

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/types.ts` -- 加 `ExportFormat = 'csv' | 'xlsx' | 'png'`、`ExportRequest`（`filter` + `format`）、`ExportResult`（`ok` / `path` / `cancelled` / `error`） -- 跨进程只传这三种格式与一个筛选对象
- [x] `src/main/services/ledger-query.ts` -- 新增 `listRaidsForExport(db, filter)`：复用 `buildWhere` / `orderClause`，不限页，返回 `{ rows, aggregates }` -- INV-5 的唯一取数口
- [x] `src/main/services/export-ledger.ts` -- 三个纯构建函数 `toCsv` / `toXlsx` / `renderHtml` + 一个 `saveExport()`（`dialog.showSaveDialog` + 写盘） -- 纯函数部分可单测，写盘只有一处
- [x] `src/shared/ipc-channels.ts` + `src/main/ipc/ledger.ts` -- 新增 `LEDGER_EXPORT` 通道并挂上 handler -- 与既有通道同风格
- [x] `src/preload/index.ts` + `src/preload/index.d.ts` -- 暴露 `ledger.export(request)` -- 渲染层只说格式
- [x] `src/renderer/views/LedgerView.vue` -- 工具栏加「导出」下拉（CSV / Excel / 图片），透传当前 `filter` 与排序，成功提示含文件名 -- 用户入口
- [x] `package.json` -- 加 `exceljs` 依赖 -- 本地生成 xlsx，运行期不联网
- [x] `tests/export-ledger.test.ts` -- 覆盖矩阵五行 + CSV 转义 + 合计对齐 -- 矩阵每行都要有落点

**Acceptance Criteria:**
- FR-06: WHEN 用户选任一格式导出，the system shall 先弹系统保存框，取消时不写任何文件。
- FR-06: WHEN 导出 CSV，the system shall 以 UTF-8 BOM 开头，金额两位小数，最后一行为合计行。
- FR-06: WHEN 导出 Excel，the system shall 把金额写成数值单元格并套 `0.00` 数字格式，合计行等于各列之和。
- FR-06: WHEN 导出图片，the system shall 包含表头、全部明细行与合计行，中文不出现方块或乱码。
- INV-5: WHEN 同一筛选条件下比较三处数字，the system shall 让导出合计、列表合计、总览合计逐项相等（容差 0.01）。
- FR-06: WHEN 当前筛选命中 0 行，the system shall 不写文件并提示，不弹保存框。

## Implementation Notes

- `export-format.ts` 里矩阵的金额保持字符串：先转 number 会把 `1234.50` 写成 `1234.5`，CSV 与图片就丢了末尾的 0。Excel 那一支由 `numericCell` 逐格转数值，失败就原样留文本，不写 `NaN`。
- 图片的隐藏窗口加了 `offscreen: true` 与 80ms 等待：Windows 上从未显示过的窗口可能一次都没绘制，`capturePage` 会返回全白图。
- 渲染层不把 `buildFilter()` 直接摊开传过去（分页字段会顺带过去），而是显式挑九个字段重建一份，分页留在屏幕上。

## Plan Change Log

- 2026-12-11（实现期）：原计划的 CSV 与图片走同一份 `toMatrix`，实现时发现金额若在矩阵里转成数字会丢末尾 0，于是把「数值化」收进 Excel 一支；矩阵本身保持两位小数字符串。不改任何验收口径。

## Review Triage Log

Quick lens 以本会话只读自查执行（无可派发子 agent）：

| # | 位置 | 发现 | 判定 | 处理 |
|---|------|------|------|------|
| 1 | `export-ledger.ts` `capturePng` | `show: false` 且未开离屏渲染时，Windows 上窗口可能从未绘制，`capturePage` 返回空白图，导出的 PNG 是一张白纸且不报错 | `medium`（用户会以为导出成功） | `patch`：`webPreferences.offscreen = true`，加载后等 80ms 再截 |
| 2 | `LedgerView.vue` `exportAs` | 解构 `buildFilter()` 时为丢掉分页留下了 `_page` / `_pageSize` 两个未使用变量，eslint 直接报错 | `low`（构建期就拦住） | `patch`：改为显式重建九个字段 |
| 3 | `LedgerView.vue` `format as ExportFormat` | 下拉命令是 `string`，强转成联合类型；模板里写错 command 会一路走到主进程才报「不支持的导出格式」 | `false`：三个 command 与类型定义同在一个文件，主进程已有白名单校验并返回明确文案，不产生错误数据 | 不处理 |

- 矩阵六行均有测试落点：`listRaidsForExport`（行数/排序/排除场次/空结果）、`toCsv`（BOM、两位小数、合计、RFC 4180 转义）、`toXlsxBuffer`（数值单元格 + `0.00` + 合计 = 列和 + 列宽）、`renderHtml`（表头/合计/千分位/HTML 转义）、`checkExportable`（0 行、300 行上限）。
- 复核：窄测 13 passed、全量 35 文件 / 301 用例通过、`npm run type-check` 无错、`npm run build` 成功、改动文件 eslint 干净。
- 无 `intent_gap` / `bad_plan`，无 loopback，`deferred-work.md` 未新增。
- 遗留：PNG 的真实渲染只能真机验收（`offscreen` 截图这条路径单测覆盖不到），已写进真机清单。

## Design Notes

**取数**：`listRaidsForExport` 与 `queryRaids` 共用 `buildWhere` + `orderClause`，唯一差别是不带 `LIMIT/OFFSET`。不抽公共函数是因为 `queryRaids` 还要算 total 与 facets，硬合并会让两边的参数互相将就；共享 WHERE/ORDER 已经足够保证口径一致，这层重复是"同一句话写两遍"而不是"两套逻辑"。若将来出现第三处调用，再抽。

**xlsx**：用 `exceljs` 而不是手写 OOXML。手写 ZIP + 六个 XML 部件要自己维护 CRC32、样式与共享字符串，任何一处写错 WPS 都能打开但显示异常——这类故障测试也难钉住。`exceljs` 是纯 JS、无原生依赖，构建期装进 asar，运行期不触网（INV-2）。

**图片**：主进程起一个 `show: false` 的 `BrowserWindow`，加载一段内联 HTML 表格（`data:text/html;charset=utf-8,` + `encodeURIComponent`），`capturePage()` 取 PNG，然后 `destroy()`。好处是表头、字号、中文用同一套渲染引擎，不需要在 canvas 里手算文本宽度。窗口高度按 `120 + 行数 × 30` 算，超过 300 行直接拒绝并提示改用 Excel——一张 500 行的图在群里也没人看得清。

**文件名**：`账本-YYYYMMDD-HHmm-<N>条.csv`，N 是本次导出行数，用户一眼能确认导的是哪一份。

## Verification

**Commands:**
- `npx vitest run tests/export-ledger.test.ts` -- 期望：全绿
- `npx vitest run` -- 期望：全量通过，无新增失败
- `npm run type-check` -- 期望：无输出错误

**Manual checks (if no CLI):**
- 打开账本，筛「本月 + 某个角色」，依次导出三种格式：CSV 在 WPS 打开中文正常、Excel 金额右对齐两位小数、图片能直接发群。
- 故意用一个含逗号与引号的副本名（手动记一笔），确认三种格式都显示原文而不是截断。
