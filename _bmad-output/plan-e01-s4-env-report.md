---
story: E01-S4
title: 环境检测报告
status: built
risk: high
route: full
route_source: auto
baseline_revision: 2e02645
context:
  - doc/data-format.md
  - doc/requirements.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-01-directory-and-pipeline.md
---

# E01-S4 · 环境检测报告

## 为什么这一条是硬闸门

开发机没有剑网三，`doc/data-format.md` §10 列的六项（角色目录命名是否带 `区服@`、是否有账号 UID 层、`current.gkp` 完整字段、真实归档文件名、心法落盘痕迹、写入频率）全部只能靠真机采回来。E02 的解析如果照猜的写，字段名一错就是整条管线返工。所以这份报告不是调试工具，是**回填文档的唯一输入**。

<frozen-after-approval>
1. 一键生成，30 秒内出结果；报告结构固定为 8 节：配置定位 / 目录树 / 角色目录命名 / UID 层 / 文件与写入频率 / 样本字段清单 / 心法痕迹 / 回填清单。
2. 六项未知在报告里各有明确落点，第【8】节直接是勾选清单，能对着改 `doc/data-format.md`。
3. 全程只读游戏目录：只 stat / readdir / read，报告写到 `%APPDATA%\jx3-ledger\reports\`。
4. 缺数据不许报错：没定位到 MY#DATA、没样本、目录整个不在，都要出报告并写明缺哪段。
5. 报告可导出为 `.txt`（UTF-8 BOM，记事本直接可读），路径在设置页可见，并可复制全文。
6. 写入频率采样只在 `current.gkp` 最近 2 分钟动过时才做（窗口 8 秒），游戏没开时立刻跳过而不是干等。
</frozen-after-approval>

## Code Map

| 文件 | 内容 |
| --- | --- |
| `src/main/services/env-report.ts` | `buildEnvReport()` 纯 node 生成器 + `saveEnvReport()` 落盘；目录树、字段扫描、写入采样都在这里 |
| `src/main/ipc/report.ts` | `report:generate`：读配置 → 重新 `locateMyData` → 生成 → 落盘，返回路径 / 全文 / 摘要 / 耗时 |
| `src/shared/types.ts` | `EnvReportResult` 联合类型 |
| `src/shared/ipc-channels.ts` | `REPORT_GENERATE` |
| `src/preload/index.ts` | `report.generate()` |
| `src/renderer/stores/app.ts` | `generateEnvReport()` |
| `src/renderer/views/SettingsView.vue` | 环境检测区块：生成 / 路径 / 摘要 / 耗时 / 打开目录 / 复制全文 / 展开全文 |
| `tests/env-report.test.ts` | 5 条：五类信息齐、无 MY#DATA 不报错、目录不存在不报错、只读（mtime 快照比对）、落盘带 BOM |

## Design Notes

**为什么用「浅层键扫描」而不是真解析。** 报告要在字段名未知的前提下工作，真解析（luadata）正是 E01-S6 才知道怎么写的事。所以只做三件事：`["键"]` 形式的键、`键 =` 形式的键、`GKP_` 标识符计数，再加文件头 300 字原文。这已经足够回答"源码之外还有没有额外字段"，且不会因为语法不兼容而整份报告崩掉。

**为什么采样要看"最近还在动"。** 用户点报告时游戏通常没在记账，此时盯 8 秒只会得到"0 次变化"这种误导性结论。改成先看 mtime：超过 2 分钟就直接写"最近一次写入在 N 分钟前，本次跳过采样"，把判断依据交给用户，而不是给一个假数据。

**为什么每次重新 `locateMyData` 而不复用配置里的 `dataDir`。** 用户可能挪过插件目录但没重配；报告本身就是"排查"，跟着最新现实走比跟着旧缓存走有用。成本是一次浅层定位（≤300 目录），秒级以内。

**为什么报告写到应用数据目录。** 铁律是只读游戏目录，而 Windows 装在 `Program Files` 下的游戏目录本来也可能没写权限。`reports/` 目录还能当历史留档，出问题时能对比前后两次报告。

**目录树为什么限 4 层 / 200 项。** 角色多的用户（十几个号）会撑爆报告，而我们要的信息在「角色 / userdata / gkp / 文件」这四层内已经齐了。截断时明确写出"已截断"，避免让人误以为目录就这么点。

## Tasks & Acceptance

- [x] 8 节结构，每节都有实际内容或明确的"未取到"说明
- [x] 目录树含角色目录真实命名；客户端层从路径反推，不硬编码 `zhcn_hd`
- [x] 角色命名 / UID 层 / 归档文件名 / 字段清单 / 心法痕迹 / 写入频率六项各有落点
- [x] `report:generate` 走主进程，渲染层拿不到路径也不做文件操作
- [x] 落盘 `.txt`（BOM），设置页显示路径、可打开目录、可复制全文
- [x] 只读验证：单测用 mtime + size 快照比对前后一致

## Verification

- `npm test` 44 passed（新增 env-report 5）
- `npm run type-check` / `npm run lint` / `npm run build` 通过
- 真机待验：在真实游戏目录点生成 → 报告八节齐全、第【8】节六项能直接勾；游戏记账中再点一次 → 写入频率有数值

## Review Triage Log

Pass 1（自审，无 reviewer subagent 可用）：

| # | finding | verdict | route | evidence |
| --- | --- | --- | --- | --- |
| 1 | `statSync` 的返回类型含 BigInt 重载，`mtimeMs` 变成 `number \| bigint`，类型检查直接炸 | accepted | 改实现 | 显式标注 `Stats`，`tsc` 复跑通过 |
| 2 | 采样在游戏没开时干等 8 秒，还给出"0 次变化"的误导结论 | accepted | 改实现 | 超过 2 分钟未写入即跳过并写明原因 |
| 3 | 报告首次生成会阻塞 IPC 8 秒，界面可能像卡死 | accepted | 改实现 | 按钮 loading + 页面写明"会额外采样 8 秒"；无 current 文件时路径直接跳过 |
| 4 | 目录树可能被多角色用户撑到几千行 | accepted | 改实现 | 深度 4 / 200 项上限，截断显式标注 |
| 5 | 要不要顺手把报告上传/发邮件 | rejected | — | epic 明确"不做：自动上传报告" |
| 6 | 要不要在生成后自动打开文件 | rejected | — | 直接弹记事本会打断用户；给"打开所在文件夹 + 复制全文"更可控 |
| 7 | 报告里含角色名与路径，是否要自动脱敏 | rejected | 部分 | 只加提示语（用户自己决定），自动脱敏会把"角色目录命名"这条证据也毁掉 |
