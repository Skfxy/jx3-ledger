---
change: framework-completion
design-doc: docs/openspec/changes/framework-completion/design.md
base-ref: e9b019dda2a14d0c51e5014fe68235a784a6a5dd
archived-with: 2026-12-04-framework-completion
---

<!-- comet-task-authority: docs/openspec/changes/framework-completion/tasks.md -->

# 实施计划 — framework-completion

## 范围与约束

- 只改主进程、数据库层、构建配置与测试基建；不动 renderer 视图、不动 IPC 频道清单、不改六表 schema 语义
- 实施方式 autonomous、TDD 纪律 tdd、审查 standard；纯配置类任务（图标、打包）以命令与产物验证代替 RED/GREEN
- 工作区 current（分支 main）；harness 引入的 `.gitignore` / `AGENTS.md` 改动属于用户自行处理的脏改动，本计划不碰

## 依赖关系

```
1.1 装依赖
  └── 1.2 external 排除 ── 1.3 rebuild 配置 ── 1.4 ABI 验证
2.1 迁移执行器 ── 2.2 事务回滚 ── 2.3 幂等 ── 2.4 增量
                                └── 3.1 openDatabase ── 3.2 失败降级
3.3 vitest 配置（2.x 的测试依赖它，可提前建）
4.1 图标 ── 4.2 builder 图标配置 ── 4.3 build:win 打包
5.1 全量检查、5.2 规格走查（收尾）
```

## 任务分解

### 1. 依赖与原生模块

- 1.1 安装 `better-sqlite3` / `@types/better-sqlite3` / `vitest`。约束：`better-sqlite3` 版本需与 Node 20 ABI 兼容，先装最新再按 ABI 报错回落。验收：`node -e "require('better-sqlite3')"` 打印版本。 <!-- comet-task-ref:f1d1988f-057d-4312-b4c7-523c01d299f5 -->
- 1.2 main 段 `rollupOptions.external` 加 `better-sqlite3`。约束：external 只影响 main 段。验收：`npm run dev` 无 Cannot find module。 <!-- comet-task-ref:ff5e1eb6-ca2f-419d-8628-b7a8ecb8a547 -->
- 1.3 `npmRebuild: true`、`asarUnpack` 增 `**/node_modules/better-sqlite3/**`、`postinstall: electron-builder install-app-deps`。约束：缺 VS Build Tools 会本地编译失败，属环境前置条件，记录不绕行。验收：`npm install` 退出码 0。 <!-- comet-task-ref:2af7fd27-c235-4035-bc17-4dbed130404b -->
- 1.4 `npx electron -e "require('better-sqlite3')"`。验收：无 NODE_MODULE_VERSION 报错。 <!-- comet-task-ref:1e6bff8b-2b24-4c41-9f9f-5dea9cd2c0a9 -->
- 回退：任一步失败，移除依赖与配置回滚到 90174b9 状态，本 change 退回 Open 重新评估。

### 2. 迁移执行器（TDD 重点）

- 2.1 先写失败测试 `tests/migrations.test.ts`（空库执行后六表齐全），再实现执行器。约束：`schema_migrations` 由执行器 `CREATE TABLE IF NOT EXISTS` 建，不写进 001；`001_init.sql` 不得修改。验收：RED → GREEN。 <!-- comet-task-ref:e4b3cec6-43ad-4365-8834-255e3453707e -->
- 2.2 事务回滚：注入含非法 SQL 的迁移，断言无该版本记录、无半成品表。先写测试。 <!-- comet-task-ref:7134f377-a168-4c76-a44e-02950b316182 -->
- 2.3 幂等：同一库连跑两次，第二次 `appliedCount === 0`。 <!-- comet-task-ref:bbc28172-cd0f-4dc8-ac9f-d25d58571d6f -->
- 2.4 增量：临时目录追加 `002_xxx.sql`，只执行该条，001 建立的数据仍在。 <!-- comet-task-ref:2f4c1dfe-6cdb-426b-9a80-64c032e10192 -->
- 高风险点：`db.transaction()` 内不能含 `BEGIN`/`COMMIT`，迁移文件不得自带事务语句。

### 3. 主进程接入与测试基建

- 3.1 `openDatabase()` 真实实现：`path.join(app.getPath('userData'), 'jx3-ledger.db')`、WAL、外键、跑迁移、返回 `{ db, close }`。验收：dev 启动后库文件存在。 <!-- comet-task-ref:5cf4ac5a-f3c2-42c6-8dbe-40c922f4bf92 -->
- 3.2 启动顺序改为先建窗口再 try/catch 初始化；`AppInfo` 加 `database: { ready, error }`；`SettingsView` 展示。约束：不新增 IPC 频道，`shared/types.ts` 变更需同步 preload 声明。验收：库文件置只读后启动，窗口正常 + 界面报错。 <!-- comet-task-ref:43f03178-458a-4965-b336-afcbc5e47d06 -->
- 3.3 `vitest.config.ts`：`environment: 'node'`，include 覆盖 `src/main/**/*.test.ts` 与 `tests/**/*.test.ts`；加 `test` / `test:watch`。验收：`npm test` 全绿。 <!-- comet-task-ref:6c594e82-fb76-4054-9808-72f118db1b28 -->
- 3.4 更新 `src/main/database/README.md`：删去"暂不引入 better-sqlite3"段落，写入加迁移步骤与 rebuild 命令。验收：照文档加一条迁移能过 `npm test`。 <!-- comet-task-ref:895a26ad-ee2f-4e25-a3a3-5c60ce0a92e0 -->

### 4. 图标与打包

- 4.1 生成 256×256 PNG 并以 PNG 帧拼 `build/icon.ico`。约束：ICO 目录项宽高字段填 0 表示 256。验收：Windows 能打开、尺寸 256×256。 <!-- comet-task-ref:aca8c734-e00b-41c2-8fec-2c456c3d9ee8 -->
- 4.2 `directories.buildResources: build` 沿用，加 `win.icon: build/icon.ico`。验收：`npm run build` 通过，exe 图标非默认。 <!-- comet-task-ref:4587b4eb-f7e9-4c78-9cd5-919d274df9f9 -->
- 4.3 `npm run build:win`。约束：首次打包需下载 electron 与 nsis 资源，失败先排查镜像。验收：`release\win-unpacked\jx3-ledger.exe` 启动、建库、窗口正常。 <!-- comet-task-ref:cfc94ba7-f6e7-4ff2-b83d-073b92dc13c4 -->
- 高风险点：未配置签名，打包会跳过签名，属预期。

### 5. 收尾

- 5.1 `type-check` / `lint` / `test` / `build` 四项同跑。约束：不得放宽既有 lint 规则。验收：四项退出码 0。 <!-- comet-task-ref:7043ce37-8ca8-47e0-a0e2-06bfe12d3d9c -->
- 5.2 对照 spec 六场景逐条走查并记录，"换安装位置"以复制 userData 库模拟。验收：结论写入 Verify 报告。 <!-- comet-task-ref:c4875cf4-c879-46cd-bb77-b8af8423bb90 -->

## 验收方式

- 每个任务的 checkbox 已写明验证手段；勾选前必须实际执行过对应命令或观察过对应行为
- 全量验收以 tasks.md 17 项全绿 + 5.1 四项命令通过为准
- 打包类任务以命令输出与 unpacked 可执行文件实际启动结果为证据，不以"配置写对了"代替
