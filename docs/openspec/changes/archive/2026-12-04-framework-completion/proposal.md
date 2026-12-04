# Proposal

## Why

工程骨架已经能启动、能渲染、能打包配置，但三块地基是空的：数据库只有 `openDatabase()` 抛错占位，`better-sqlite3` 根本没装；`build:win` 打包链路一次都没验证过，也没有应用图标；项目没有任何自动化测试入口，AGENTS.md 里"解析器先写测试"的要求目前没有落地条件。

这三件事拖到 M1 再补代价最高。原生模块的 ABI 对齐和 asar 解包属于"装完才发现要返工"的问题，一旦采集管线、解析器写了一半再动构建配置，排查成本会翻几倍。现在补，改动面只在主进程与构建配置，不碰任何业务逻辑。

## What Changes

- 引入 `better-sqlite3` 作为主进程数据库驱动，配 `@electron/rebuild` 对齐 Electron 31 的 Node ABI；`electron-builder.yml` 的 `npmRebuild` 从 `false` 改为可用配置，`asarUnpack` 覆盖原生模块，保证安装包里能加载 `.node`
- `openDatabase()` 从抛错占位改成真实实现：在 `app.getPath('userData')` 下建库，开启 WAL 与外键约束，按文件名顺序执行 `migrations/*.sql` 并用版本表记录，重复启动不重复执行
- 建立 vitest 测试基线：node 环境跑主进程纯逻辑，新增 `npm test` / `npm run test:watch`，先补一个数据库冒烟测试（建库成功、六张表齐全、二次打开不重复迁移）
- 生成占位应用图标 `build/icon.ico`（256×256）并接入 electron-builder，跑通 `npm run build:win` 产出可安装的 NSIS 包
- 启动流程接入数据库初始化，初始化失败时窗口照常打开并暴露错误状态，不静默退出

**不做**：不新增任何用户可见业务功能，不改六表结构，不动 renderer 视图与 IPC 频道，不写业务 repository 层。

## Capabilities

### New Capabilities

- `local-persistence`: 应用本地数据库的生命周期行为——库文件位置、首次初始化、迁移执行与幂等、失败时的降级表现

### Modified Capabilities

（无。项目当前还没有任何 capability，这是第一个。）

## Impact

- 代码：`src/main/database/index.ts`（占位改实现）、新增迁移执行器与测试文件、`src/main/index.ts`（启动流程接入）、`package.json`（依赖与脚本）、`electron-builder.yml`（原生模块与图标）、新增 `build/icon.ico` 与 `vitest.config.ts`
- 依赖：新增 `better-sqlite3`、`@electron/rebuild`、`vitest`；`@types/better-sqlite3`
- 风险：原生模块必须与 Electron 31 的 ABI 匹配，开发期 `npm run dev` 与打包后运行是两条不同的加载路径，两条都要验证
- 不受影响：纯本地不联网约束、六表 schema 语义、IPC 频道清单、renderer 任何视图
