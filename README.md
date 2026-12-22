# 话游-剑三本地账册（jx3-ledger）

读取茗伊插件（MY_GKP）金团记录，自动把每场 10 人以上 PVE 副本的工资与花费记进本地账本。

**当前状态：框架已搭建，功能未实现。** 本文档说明框架包含什么、缺什么，便于接手后按 M0–M5 继续。

---

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面 | Electron 31 |
| 前端 | Vue 3.5 + TypeScript + `<script setup>` |
| UI | Element Plus 2.9 |
| 状态 | Pinia |
| 路由 | vue-router 4（hash 模式） |
| 构建 | electron-vite 2 + Vite 5 |
| 打包 | electron-builder 24 |

> 数据库 `better-sqlite3` **尚未引入**，原因见下节。

---

## 目录结构

```
src/
├── main/                     Electron 主进程
│   ├── index.ts              应用入口：单实例锁、生命周期
│   ├── window.ts             主窗口创建、外链拦截、环境信息
│   ├── ipc/                  IPC 注册（app / window）
│   └── database/             SQLite 层（当前只有表结构）
│       ├── index.ts          连接契约占位
│       └── migrations/001_init.sql
├── preload/
│   ├── index.ts              contextBridge 白名单 API
│   └── index.d.ts            Window.electronAPI 类型声明
├── renderer/                 Vue 3 渲染进程
│   ├── index.html
│   ├── main.ts               挂载应用、注册 Element Plus 与图标
│   ├── App.vue
│   ├── layouts/AppLayout.vue 侧边导航 + 顶栏 + 内容区
│   ├── components/PageShell.vue
│   ├── views/                6 个占位页面
│   ├── router/index.ts
│   ├── stores/app.ts
│   └── styles/index.css
└── shared/                   主/渲染共享
    ├── types.ts              领域类型（Character / Raid / Loot / Account …）
    ├── ipc-channels.ts       IPC 频道常量
    └── constants.ts          门槛人数、进程名、目录名等常量
```

---

## 命令

```bash
npm install          # 安装依赖
npm run dev          # 开发（主进程 + 渲染进程热更新）
npm run build        # 类型检查 + 构建
npm run build:win    # 打 Windows 安装包到 release/
npm run type-check   # 主进程 + 渲染进程分别检查
npm run lint         # ESLint
npm run format       # Prettier
```

---

## 框架已完成的

- [x] Electron + Vue 3 + TS 双进程工程，`dev` / `build` / 打包配置齐备
- [x] 主进程窗口管理：单实例锁、防白屏、外链走系统浏览器、禁止应用内导航
- [x] IPC 分层：频道常量集中、handler 按域拆分、preload 只暴露具体方法
- [x] 安全基线：`contextIsolation` / `sandbox` / `nodeIntegration: false` / CSP
- [x] Vue 3 应用骨架：路由（hash）、Pinia、Element Plus 中文包、图标全局注册
- [x] 布局与 6 个占位页面，路由与左侧导航已打通
- [x] 领域类型定义（角色、场次、掉落、收支、导入日志、应用信息）
- [x] 数据库表结构 `001_init.sql`，与 `doc/plan.md` 第 4 节一致
- [x] ESLint + Prettier + EditorConfig + `.gitignore`
- [x] 设置页展示运行环境，可用来验证 IPC 链路是否通

## 框架未做的（按里程碑）

| 里程碑 | 内容 |
|---|---|
| M0 | 游戏目录配置向导、`MY#DATA` 定位与校验、多目录管理、环境检测 |
| M1 | better-sqlite3 接入、迁移执行、`.jx3dat` 解析（GBK + Lua）、目录监听、幂等入库 |
| M2 | 场次归并、角色档案、手动修正与追加、留痕 |
| M3 | 账本列表、场次详情、角色、设置的真实界面 |
| M4 | 进程检测、开机自启、托盘、悬浮球 |
| M5 | 统计图表、导出、打包发布 |

**为什么现在没装 better-sqlite3**：原生模块，装完必须 `electron-rebuild` 才能被 Electron 加载。框架阶段不引入，避免 `npm install` 卡在编译；M1 写查询时一次性接入，那时也正好要写迁移执行逻辑。

---

## 下一步（M0）

1. 主进程加 `services/game-dir.ts`：目录校验（上下 2 层找 `MY#DATA`）、多目录配置读写
2. `ipc/game-dir.ts` + preload 暴露 `selectDirectory` / `validateGameDir` / `listGameDirs`
3. `views/SetupWizardView.vue` 实现向导
4. 未配置时采集层不启动，界面显示 `unconfigured`

---

## 文档

- [AGENTS.md](AGENTS.md) 编码规范与硬约束
- [doc/plan.md](doc/plan.md) 开发计划
- [doc/requirements.md](doc/requirements.md) 需求规格与验收标准
- [doc/architecture.md](doc/architecture.md) 采集管线与状态机
- [doc/data-format.md](doc/data-format.md) 茗伊数据格式（源码校正版）
- [doc/decisions.md](doc/decisions.md) 技术决策记录
