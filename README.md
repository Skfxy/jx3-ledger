# 话游-剑三本地账册（jx3-ledger）

《剑网3》本地 PVE 记账桌面工具：只读茗伊角色统计与聊天记录，自动识别副本收支并记入本地账本；数据全部保存在本机，不联网上传。

## 功能

- 自动记账：监听茗伊聊天库与角色在场数据，自动识别副本进本、拍卖/补贴与到账工资并收口成账。
- 角色页：按角色汇总场次与净收益，展示/维护背包金币并支持勾选计入金币合计；自动适配角色心法。
- 实时反馈：角色登录后悬浮球展示对应门派的白色矢量图标；新自动记账成功时弹出系统/应用内提示。
- 账本与统计：场次列表、详情、改账（改金额/合并/拆分/撤销）、统计与 Excel 导出。
- 数据本地化：打包版数据默认存放在 `<安装目录>\data`，支持从旧版 `%APPDATA%\jx3-ledger` 一次性迁移；卸载默认保留数据目录。
- 环境诊断：游戏目录检测、采集流水线诊断、环境报告与错误日志。

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面 | Electron 36 |
| 前端 | Vue 3.5 + TypeScript + `<script setup>` |
| UI | Element Plus 2.9 + Pinia + vue-router 4 |
| 存储 | better-sqlite3（本地 SQLite，WAL，迁移脚本逐版执行） |
| 构建/打包 | electron-vite 2 + Vite 5 + electron-builder 24 |

## 命令

```bash
npm install          # 安装依赖
npm run dev          # 开发（主进程 + 渲染进程热更新）
npm run build        # 类型检查 + 构建
npm run build:win    # 打 Windows 安装包到 release/
npm run type-check   # 主进程 + 渲染进程分别检查
npm run lint         # ESLint
npm run test         # Vitest 单元/集成测试
npm run icon         # 从母版重新生成应用图标
```

## 目录结构

```
src/
├── main/                    Electron 主进程（数据库、IPC、采集/识别服务、窗口/托盘/悬浮球）
│   ├── database/            SQLite 连接、迁移执行与 migrations/*.sql
│   ├── ipc/                 按域拆分的 IPC handler
│   └── services/            目录检测、聊天入库、角色/心法/金币、数据迁移等
├── preload/                 contextBridge 白名单 API
├── renderer/                Vue 3 渲染进程（账本、角色、统计、设置、悬浮球）
└── shared/                  主/渲染共享类型、常量与工具
build/                       应用图标母版/产物、NSIS 自定义脚本
resources/                   托盘图标
scripts/                     图标生成、门派图标拉取、Windows 打包等开发脚本
tests/                       Vitest 测试
```

## 数据目录

- 开发模式：`%APPDATA%\jx3-ledger`
- 打包安装版：`<安装目录>\data`（如安装目录不可写则回退 `%APPDATA%\jx3-ledger`）
- 首次运行 1.1.0+ 且检测到旧版数据时，会弹窗确认后迁移核心数据（账本库、配置、日志、报告、快照、归档源文件），校验通过后清理旧目录。
- 卸载程序默认保留安装目录下的 `data`，避免误删历史账本。

## 文档

- [AGENTS.md](AGENTS.md) 编码规范与硬约束
- [doc/requirements.md](doc/requirements.md) 需求规格与验收标准
- [doc/architecture.md](doc/architecture.md) 采集管线与状态机
- [doc/data-format.md](doc/data-format.md) 茗伊数据格式（源码校正版）
- [doc/decisions.md](doc/decisions.md) 技术决策记录