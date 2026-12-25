# 架构与采集管线

> 更新：2026-12-25
> 前置阅读：`data-format.md`

---

## 1. 前置条件：游戏路径由用户指定

程序不自动探测游戏安装路径。用户选择游戏根目录后：

1. 定位 `MY#DATA`（支持正式服旗舰 / 无界，单目录）；
2. 校验目录存在、可读，并至少有一个有效角色数据目录（含 `info.jx3dat` 或 `userdata/chat_log/`）；
3. 保存到 `config.json`，随后通过统一入口启动采集器；
4. 未配置有效目录时不启动任何采集器，历史账本仍可查看。

---

## 2. 采集器生命周期

统一入口：`src/main/services/collectors.ts`

- `startCollectors(dataDir)`：先停旧采集，再修复占位角色名，随后同时启动
  - 聊天库监听 `startChatlogIngest`
  - 当前角色轮询 `startPresenceWatcher`
  - 心法同步 `startSchoolSync`
  - 聊天记账诊断 provider
- `stopCollectors()`：全部停止并清空诊断 provider。
- `forceChatlogPoll()`：游戏退出等时机强制补扫；若监听意外不在但目录仍有效，会先重启采集器再扫。

应用启动与保存/切换游戏目录都走同一入口，避免只启动角色轮询而漏掉聊天记账。

---

## 3. 自动记账管线

```
聊天库 chatlog_*.v2.db
  → chatlog-reader（只读/临时副本快照，按 size+mtime 缓存）
  → chatlog-parse（系统/房间频道与第一人称金额信号）
  → chatlog-runtime（按角色目录增量扫描、身份解析、结算收口）
  → chatlog-ledger（幂等入库：characters / raids / raid_accounts / raid_chat_sources）
  → 通知界面刷新 + 托盘摘要 + 提示音/提示条
```

- 身份解析优先用 `role_dir` 匹配已有角色，其次读 `info.jx3dat` 获取真名/区服；`dungeon_stat` 的空名或纯数字名视为无效。
- 识别不到真名时保存占位角色；下次启动由 `character-repair` 按 `role_dir` 合并到真名角色，迁移名下账目后删除空壳。
- 同一场次按 `content_hash` 幂等，删除自动账会写 `deleted_raids` 墓碑防止回建。
- 仅识别系统第一人称消息，不解析全服公告；旧库兼容历史结算广播。

---

## 4. 当前角色、心法与金币

### 4.1 当前登录角色

只读证据链：游戏进程启动时间 → `SG#data/<guid>.jx3dat` → `info.jx3dat` → 角色日志活动时间与下线标记 `OnUserSettingsRelease`；旧客户端缺失这些文件时退回 `dungeon_stat` 兜底。

### 4.2 心法同步

`character-school-sync` 监听角色数据变化，从 `info.jx3dat` 的门派信息与 `userdata.db` 等本地来源推断并写入心法；写入前优先保留用户已确认的心法，自动记账新建角色后立即补同步。

### 4.3 背包金币同步

- 数据源为茗伊角色统计快照（`userdata.db` 中 `tAlertTodayVal -> d.money`），属于登录/下线快照，非实时余额。
- 以 `size + mtime` 缓存源文件，只在变化时重解析；记录快照时间与同步时间，防旧值倒退。
- 手动修改后标记 `gold_manual = 1`，自动同步不再覆盖；角色页可“恢复自动”。
- 角色下线/切换时延迟补同步一次，应用启动时做一次全量同步。
- 匹配角色只按 `role_dir` 精确对应，避免同名或 guid 串值。

---

## 5. 账本读写与编辑

- `ledger-store.ts`：人工补记、明细重算、列表、总汇总、今日汇总。
- `ledger-query.ts`：账本筛选分页、角色页、统计。
- `ledger-edit.ts`：仅保留行内改金额（改完置 `totals_locked = 1`，并写 `edit_logs` 审计留痕）。
- `ledger-delete.ts`：删除整场或角色（级联），清理关联明细与改账留痕，自动账写墓碑。
- 已撤下且不再提供：合并、拆分、撤销、最近改账相关 IPC 与弹窗。

---

## 6. 数据目录

程序数据目录（安装版默认 `<安装目录>\data`，开发模式 `%APPDATA%\jx3-ledger`）：

- `jx3-ledger.db`：账本 SQLite；
- `config.json`：游戏目录等配置；
- `logs/`：错误日志；
- `reports/`：环境检测报告。

数据目录只含上述内容，不再创建 `tmp/`、`sources/` 等旧归档目录。卸载默认保留 `data`。