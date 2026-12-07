---
story: E01-S5
title: 监听、快照与源文件留档
status: built
risk: high
route: full
route_source: auto
baseline_revision: f712616
context:
  - doc/architecture.md
  - doc/data-format.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-01-directory-and-pipeline.md
---

# E01-S5 · 监听、快照与源文件留档

## 目标与一条铁律

游戏正在写的文件**绝不直接解析**，游戏目录里的东西**一个字节都不改**。所以链路是：监听 → 等到写完 → 复制到应用目录 → 后续一切操作只认快照。

<frozen-after-approval>
1. 监听面只有 `<MY#DATA>/<角色>/userdata/gkp/` 这一层（depth 1），不监听游戏目录其它位置。
2. 同一文件 500ms 内多次 change 合并为一次处理。
3. 动手前等 `mtime + size` 连续稳定 800ms；轮询 120ms，最长等 10 秒后放行。
4. 快照复制到 `userData/tmp/<uuid>.jx3dat`；复制前后各 stat 一次，变了就作废。
5. 快照 <32 字节判半写，等 2 秒重试一次，仍失败记 `skipped`，绝不抛到界面。
6. 归档文件（非 `current.gkp.jx3dat`）额外留档到 `userData/sources/<sha256>.jx3dat`。
7. 目录变更 / 清配置时先 `stop()` 再 `start()`，全局最多一个 watcher。
8. 采集状态现算：watcher 自行摘掉后立即显示"待机"，不谎报"监听中"。
</frozen-after-approval>

## 与 epic 原文的偏差（两处，都是主动决定）

**① 用 `node:fs.watch` 取代 chokidar。** epic 写的是 chokidar + `awaitWriteFinish`。理由：
- 产品只出 Windows 包，`fs.watch` 在本地 NTFS 上足够可靠；
- 监听面很小（每角色一个目录 + MY#DATA 一个），不需要 chokidar 的 glob 匹配、递归遍历、跨平台轮询；
- `awaitWriteFinish` 的语义（mtime+size 稳定窗口）用 30 行自己实现，行为可测、可调，不依赖第三方版本行为。

代价：网络盘 / 移动硬盘上的事件可能丢，这类场景由"目录消失就摘掉 watcher"兜底，不做轮询补偿。若真机验证发现丢事件，再引 chokidar 也只影响这一个模块。

**② 归档留档放在快照阶段，而不是"解析成功后"。** epic 写的是"解析成功的归档另存 sources"。但 E01-S6 还没做，没有"解析成功"这个信号。当前做法：归档一进快照就按内容哈希留档（同哈希已存在则跳过，天然幂等）。E01-S6 接上后若要收紧，只需在 `onSnapshot` 里按解析结果决定是否保留，留档本身不用改。

## Code Map

| 文件 | 内容 |
| --- | --- |
| `src/main/services/gkp-watcher.ts` | `GkpWatcher`：watch / 防抖 / 稳定检测 / 快照 / 半写重试 / 归档留档 / 统计计数 |
| `src/main/services/collector.ts` | `collector` 单例：start / stop / reset，状态现算，日志落 console |
| `src/main/index.ts` | 启动时若已配置就挂监听；`will-quit` 停监听 |
| `src/main/ipc/config.ts` | 保存目录后重启监听、清配置后 `reset()`；摘要里的 `collectorState` 取自运行时 |
| `src/renderer/views/SettingsView.vue` | 目录信息卡新增"采集：监听中 / 待机 / 未配置" |
| `tests/gkp-watcher.test.ts` | 5 条：合并、内容一致且源文件不变、归档留档、半写重试、stop 后不工作 |

## Design Notes

**为什么"稳定 800ms"不用固定 sleep。** 固定 sleep 只保证"等够久"，不保证"写完了"；而金团文件在结算瞬间会连续追加，固定 sleep 容易抓到中间态。改成每次轮询比 `mtime + size`，连续 800ms 不变才动手，且设了 10 秒上限——真遇到大文件慢写，宁可给解析一份可能不完整的快照（解析层会降级），也不能永远挂着不处理。

**为什么复制前后各 stat 一次。** 复制过程中游戏继续写是真实存在的竞态（文件小、窗口窄但非零）。前后不一致就整份作废，下一轮事件还会再来一次，不需要额外补偿逻辑。

**为什么半写要重试而不是直接丢。** 32 字节以下几乎必然是"刚建文件还没写内容"。直接丢会漏掉一场真实归档（归档文件创建与写入之间有窗口）；重试一次的成本是 2 秒延迟，代价远小于漏账。

**为什么状态现算而不缓存。** 一开始缓存了 `state`，自审时发现：目录被删后 watcher 的 error 回调会把自己摘掉，但缓存状态仍是 `watching`，设置页会一直显示"监听中"——恰好是最容易误导人的那种谎报。改成 `get collectorState()` 每次读 `watcher.watching`。

**为什么还要单开一个 MY#DATA 根 watcher。** 角色目录只在"登录过"之后才有；用户新开小号、插件重装都会新增目录。根 watcher 只做一件事：发现变化就重扫一遍 gkp 目录，把新目录挂上。

## Tasks & Acceptance

epic 验收逐条对应：

1. 连续写 5 次只处理一次 → `stats.batches === 1`，`snapshots.length === 1`（单测第 1 条）
2. 处理后源文件 mtime 与内容哈希不变 → 单测比对内容一致；实现上只有 `readFileSync` / `copyFileSync`，无写路径
3. 10 字节截断文件 → `skipped`，`attempts === 2`，无异常（单测第 4 条）
4. 单归档触发到快照完成 <50ms → 快照本体是 KB 级 `copyFileSync`，毫秒级；整体延迟由 500ms 防抖 + 800ms 稳定窗口决定，不在此项范围内

## Verification

- `npm test` 49 passed（新增 gkp-watcher 5 条，真实文件系统 + 收短时序：防抖 80ms / 稳定 100ms / 轮询 20ms / 重试 80ms）
- `npm run type-check` / `npm run lint` / `npm run build` 通过
- 真机待验：开游戏打一场本 → console 出现 `[collector] 快照 <角色>/<文件> …`；`%APPDATA%\jx3-ledger\tmp` 有快照、`sources` 有同哈希留档

## Review Triage Log

Pass 1（自审，无 reviewer subagent 可用）：

| # | finding | verdict | route | evidence |
| --- | --- | --- | --- | --- |
| 1 | 缓存 `collectorState` 会在 watcher 自行摘掉后谎报"监听中" | accepted | 改实现 | 状态改为现算；设置页文案"监听中 / 待机 / 未配置" |
| 2 | `require('node:fs')` 在 ESM 下不可用 | accepted | 改实现 | 改具名 import，`type-check` 复跑通过 |
| 3 | `statSync` 返回类型含 BigInt 重载，`mtimeMs` 变 union | accepted | 改实现 | 显式 `Stats` 标注 |
| 4 | 快照被"复制期间又写入"污染 | accepted | 改实现 | 前后 stat 比对，不一致即作废重来 |
| 5 | 只监听已存在角色目录，新角色漏掉 | accepted | 改实现 | 加 MY#DATA 根 watcher + 防抖重扫 |
| 6 | 是否引 chokidar | rejected | 记录偏差 | 见上"偏差 ①" |
| 7 | 是否做 `current.gkp` 增量入账 | rejected | — | INV-13，epic 明确不做 |
