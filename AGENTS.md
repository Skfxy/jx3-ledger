# JX3 Ledger - AI编码指令

> 本文件为AI编码助手提供项目上下文和编码规范
> 最后更新：2026-12-04

---

## 项目简介

剑网三副本账本桌面工具：读取茗伊插件（MY_GKP）的金团记录，自动把每场 10 人以上 PVE 副本的工资与花费记进本地账本。

**目标用户**：经常打金团的剑网三 PVE 玩家

**核心价值**
- 打完就自动有一笔账，不用再手动抄金团面板
- 多角色、多心法、多区服统一归档
- 收支、掉落、净收益一眼看清，支持手动修正与追加

---

## 四条硬约束（违反即返工）

0. **游戏路径只能来自用户配置**。不做自动探测、不做跨盘搜索。开发机没有安装游戏，任何猜测都无法验证；猜错的代价是"软件看起来没反应"。路径只存于用户配置（`config.json` 的 `gameDirs` 数组），不硬编码、不从注册表推断、不从快捷方式解析。
1. **纯本地、不联网**。不发任何网络请求，不接统计，不上传。所有依赖必须可离线运行（字体、图标一律本地打包）。
2. **对游戏目录只读**。只复制、只解析，绝不写入、改名、删除 `MY#DATA` 下任何文件。任何"帮用户修一下插件数据"的念头都是错的。
3. **不读游戏内存、不做进程注入**。桌面端只允许：查进程是否存在、读磁盘文件、读窗口标题。跨越这条线会被反作弊盯上，也会毁掉这个工具。

---

## 技术栈

| 类别 | 技术 | 版本 | 说明 |
|---|---|---|---|
| 桌面框架 | Electron | ^31.0.0 | |
| 前端 | Vue 3 | ^3.5.0 | `<script setup>` + 组合式 API |
| 语言 | TypeScript | ~5.4.5 | 严格模式 |
| UI 库 | Element Plus | ^2.8.0 | 中文桌面端组件库 |
| 状态管理 | Pinia | ^2.2.0 | |
| 路由 | vue-router | ^4.4.0 | |
| 数据库 | SQLite (better-sqlite3) | ^11.0.0 | 原生模块，需 electron-rebuild |
| 图表 | ECharts + vue-echarts | ^5.5.0 | |
| 构建 | electron-vite + @vitejs/plugin-vue | ^2.3.0 | |
| 文件监听 | chokidar | ^3.6.0 | `awaitWriteFinish` 必开 |
| 编码转换 | iconv-lite | ^0.6.3 | GBK → UTF-8 |
| Lua 解析 | luadata | latest | 解析 `.jx3dat` 的 Lua table |
| 打包 | electron-builder | ^24.0.0 | |

**脚手架基线**：沿用本机 `C:\Users\xnyf\Desktop\vue-temp` 已验证的配置（Vue 3.5 + Element Plus + Pinia + vue-router + Vite 5 + TS + vitest + eslint/prettier + unplugin-vue-components/icons），把 Renderer 部分迁进来，再套 electron-vite 的主进程与 preload。**注意**：`vue-temp` 是 `"type": "module"`，主进程打包为 CJS 时会冲突，需在主进程侧单独指定输出格式。

---

## 项目结构

```
jx3-ledger/
├── AGENTS.md
├── doc/
│   ├── plan.md               # 开发计划
│   ├── requirements.md       # 需求规格与验收标准
│   ├── architecture.md       # 采集管线与状态机
│   ├── data-format.md        # 茗伊数据格式（源码校正版）
│   └── decisions.md          # 技术决策记录
├── src/
│   ├── main/                 # 主进程（Node 环境）
│   │   ├── index.ts
│   │   ├── window.ts         # 主窗口 + 悬浮球
│   │   ├── database/         # SQLite：schema、migrations、各表操作
│   │   ├── ipc/              # IPC handler，按域拆分
│   │   └── services/
│   │       ├── game-dir.ts          # 目录配置、校验、MY#DATA 定位、失效复检
│   │       ├── game-watcher.ts      # 进程探测、进本/出本判定
│   │       ├── gkp-watcher.ts       # 目录监听、归档检测
│   │       ├── gkp-snapshot.ts      # 快照复制（防半写）
│   │       ├── gkp-parser.ts        # GBK 解码 + Lua 解析 + 字段归一化
│   │       ├── raid-assembler.ts    # 记录 → 场次 → 账本条目
│   │       ├── school-infer.ts      # 心法推断链
│   │       ├── diagnostics.ts       # 环境检测报告
│   │       └── exporter.ts          # CSV / Excel / 图片
│   ├── preload/
│   │   └── index.ts          # 仅暴露白名单 API
│   ├── renderer/             # Vue 3
│   │   ├── views/            # LedgerView / RaidDetail / Characters / Statistics / Settings / SetupWizard
│   │   ├── components/       # RecordTable / RaidCard / ManualEntryDialog / FloatingBall
│   │   ├── stores/           # Pinia
│   │   ├── router/
│   │   └── styles/
│   └── shared/
│       ├── types.ts          # 主/渲染共享类型
│       └── constants.ts
├── resources/                # 图标、字体等离线资源
├── electron-builder.yml
├── electron.vite.config.ts
├── package.json
└── tsconfig.json
```

---

## 编码规范

### TypeScript

- `strict: true`，不开 `any` 逃生口；确实未知用 `unknown` 再收窄
- 对象形状用 `interface`，联合/映射/工具类型用 `type`
- **解析外部数据（`.jx3dat`）的入参一律视为不可信**：字段可能缺、类型可能错、值可能是 `nil`，先过一遍校验函数再进业务层

### Vue 3

- 统一 `<script setup lang="ts">`，不写 Options API
- 组件文件 PascalCase；组合式函数 `useXxx.ts` 放 `composables/`
- Props 用 `defineProps<{...}>()` 类型声明
- 状态只走 Pinia，组件内不跨层直接读 `window.electronAPI`
- **不许在渲染进程 import `fs` / `path` / `better-sqlite3`**，一律走 IPC

### 命名

| 类型 | 规则 | 示例 |
|---|---|---|
| 组件 | PascalCase | `RaidDetail.vue` |
| 组合式函数 | camelCase + `use` 前缀 | `useLedgerFilter.ts` |
| 服务/工具 | kebab-case | `gkp-parser.ts` |
| 常量 | UPPER_SNAKE_CASE | `MIN_RAID_SIZE` |
| 数据库表 | snake_case 复数 | `raid_accounts` |

### 代码风格

2 空格缩进、单引号、不写分号、尾逗号（与 `vue-temp` 的 prettier 配置保持一致）

---

## 架构原则

**主进程**：所有文件读写、SQLite、进程探测、目录监听都在这里。渲染进程永远拿不到文件路径。

**渲染进程**：只管展示与交互，数据通过 `window.electronAPI.xxx()` 请求。

**IPC**：
- 类型定义集中在 `src/shared/types.ts`，主进程 handler 与 preload 引用同一份
- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`
- 只暴露具体方法名，不暴露 `invoke(channel, ...)` 这种万能口子

**数据库**：
- 全部封装在 `src/main/database/`，一律 `prepare()` 预编译语句
- 写操作包事务；跨表写入（raid + accounts + loot）必须一个事务
- 迁移用 `migrations/NNN_name.sql`，只增不改

---

## 常用命令

```bash
npm run dev              # 开发（主进程 + 渲染进程热更新）
npm run build            # 构建
npm run build:win        # 构建 Windows 安装包
npm run rebuild          # electron-rebuild（装完依赖必须先跑）
npm run lint             # ESLint
npm run type-check       # vue-tsc 类型检查
npm run test:unit        # vitest
```

---

## 开发纪律

- **解析器先写测试再写实现**。手搓几个 `.jx3dat` 样本（含 GBK 中文、`bDelete=true`、`szPlayer='System'`、负数金额、缺字段的坏文件）放进 `test/fixtures/`
- **任何字段访问都要容错**。茗伊升级改字段是常态，解析失败必须降级成"本场待人工确认"，而不是崩溃或静默丢数据
- **原始文件留档**。解析过的归档文件复制一份进 `%APPDATA%/jx3-ledger/sources/`，出问题能回溯
- **幂等**。同一文件重复扫描不得产生第二条账本记录，唯一键见 `data-format.md` 第 8 节

---

## 禁止事项

- 禁止自动探测/猜测游戏安装路径（必须用户显式指定并通过校验）
- 禁止在没有有效目录配置时启动采集层
- 禁止在渲染进程操作数据库或文件系统
- 禁止写入游戏目录
- 禁止任何网络请求（包括"检查更新"）
- 禁止把 `bDelete=true` 的记录当作有效数据
- 禁止把 `szPlayer === 'System'` 的收支算进个人工资
- 禁止在没有快照的情况下直接解析游戏正在写的文件
- 禁止提交 `node_modules`、`out`、`dist`
- 禁止忽略 TypeScript 报错、禁止 `@ts-ignore`

---

## 相关资源

- [开发计划](doc/plan.md)
- [需求规格](doc/requirements.md)
- [架构与采集管线](doc/architecture.md)
- [茗伊数据格式](doc/data-format.md)
- [技术决策记录](doc/decisions.md)
