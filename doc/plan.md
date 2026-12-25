# 剑网三本地账本工具 - 开发说明

> 更新日期：2026-12-25
> 版本：1.1.x（聊天记录自动记账）

---

## 1. 项目定位与边界

**一句话**：让金团玩家打完副本、下线落盘后自动多出一笔准确的本地账，不用再对着面板手抄。

**做什么**
- 后台常驻，监听茗伊聊天库与角色数据，自动识别本场收支并收口成账
- 自动识别当前角色并适配心法，维护角色背包金币
- 支持账本筛选、详情、行内改金额、手动补记、删除、统计与导出
- 环境检测报告与错误日志，数据目录本地化并支持旧版迁移

**不做什么**

| 不做 | 原因 |
|---|---|
| 联网、云同步、账号体系 | 纯本地工具 |
| 读游戏内存 / 注入 / hook | 触碰反作弊红线 |
| 写入游戏目录 | 只读保护用户数据 |
| 解析旧 GKP 金团 `.jx3dat` | 文件加密不可读，链路已移除 |
| 合并 / 拆分 / 撤销 / 最近改账 | 入口已撤下并确认不再恢复 |
| 开发示例数据（MOCK） | 已移除，界面只展示真实数据 |

---

## 2. 技术选型

| 类别 | 选择 |
|---|---|
| 桌面框架 | Electron 36 |
| 前端 | Vue 3.5 + TypeScript（`<script setup>`） |
| UI | Element Plus 2.9 + Pinia + vue-router 4 |
| 数据库 | SQLite + better-sqlite3（13.x 预编译 N-API） |
| 构建/打包 | electron-vite 2 + Vite 5 + electron-builder 24 |
| 日期/导出 | dayjs + exceljs |
| 编码转换 | iconv-lite（GBK 读取 `info.jx3dat`） |

---

## 3. 当前模块

- **采集与识别**：`collectors.ts` 统一管理聊天监听、角色轮询、心法同步；`chatlog-reader/parse/runtime/ledger` 完成聊天记账。
- **角色**：`current-role.ts` 识别当前在线角色；`character-repair.ts` 修复占位角色名；`character-school-*` 心法识别与同步；`role-gold-sync.ts` 同步金币快照。
- **账本**：`ledger-store.ts` 人工补记/重算/汇总；`ledger-query.ts` 查询与统计；`ledger-edit.ts` 行内改金额；`ledger-delete.ts` 删除；`export-*` 导出。
- **设置与诊断**：`game-dir.ts` 目录校验；`env-report.ts` 环境报告；`storage-dirs.ts` / `data-location.ts` 数据目录与迁移；`logger.ts` 错误日志。
- **界面**：LedgerView / RaidDetailView / CharactersView / StatisticsView / SettingsView / SetupWizardView 与通用组件、悬浮球。

---

## 4. 验证与交付

```bash
npm run type-check
npm run lint
npm test
npm run build        # 仅需要验证构建时运行
npm run build:win    # 需要发版时才运行
```

当前阶段按用户要求只改代码与文档，未经确认不打包、不提交推送。

---

## 5. 后续方向

- 继续依据真实聊天库样本完善识别边界与回归测试
- 优化角色/金币/心法同步的边界情况
- 持续清理不再使用的入口与死代码，保持文档与实现一致