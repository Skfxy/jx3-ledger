# Tasks

## 1. 依赖与原生模块接入

- [x] 1.1 安装 `better-sqlite3`、`@types/better-sqlite3`、`vitest`，验证 `node -e "require('better-sqlite3')"` 能加载且 `package.json` 依赖段正确 <!-- comet-task:f1d1988f-057d-4312-b4c7-523c01d299f5 -->
- [x] 1.2 在 `electron.vite.config.ts` 的 main 段把 `better-sqlite3` 加入 `rollupOptions.external`，验证产物仍保留外部引用（`out/main/index.js` 中为 `require("better-sqlite3")` 而非内联代码） <!-- comet-task:ff5e1eb6-ca2f-419d-8628-b7a8ecb8a547 -->
- [x] 1.3 改 `electron-builder.yml`：`asarUnpack` 增补 `**/node_modules/better-sqlite3/**`；因 13.x 为 N-API 预编译且本机无 VS 编译器，`npmRebuild` 保持 `false`、不引入 `install-app-deps`；`npm install` 退出码 0 <!-- comet-task:2af7fd27-c235-4035-bc17-4dbed130404b -->
- [x] 1.4 验证原生模块在 Electron 内可用：Electron 36.9.5（Node 22.19）下 `new Database()`、建表、查询均正常；Electron 31（Node 20.18，N-API 9）因预编译 `NAPI_VERSION=10` 硬崩（退出码 `0xFFFF7003`），故升级 Electron <!-- comet-task:1e6bff8b-2b24-4c41-9f9f-5dea9cd2c0a9 -->

## 2. 迁移执行器

- [x] 2.1 实现 `schema_migrations` 表（`version` / `applied_at`）与执行器（读 `migrations/*.sql` 排序、跳过已记录、逐条执行），验证单测：空库执行后 `sqlite_master` 中六张业务表全部存在 <!-- comet-task:e4b3cec6-43ad-4365-8834-255e3453707e -->
- [x] 2.2 每条迁移包 `db.transaction`，验证单测：注入一条故意报错的迁移，事务回滚且 `schema_migrations` 无该版本记录 <!-- comet-task:7134f377-a168-4c76-a44e-02950b316182 -->
- [x] 2.3 验证幂等单测：同一库连续执行两次，第二次 `appliedCount` 为 0 且版本记录不变 <!-- comet-task:bbc28172-cd0f-4dc8-ac9f-d25d58571d6f -->
- [x] 2.4 验证增量单测：新增一个 `002_*.sql` 后只执行该条，`001` 建立的表与数据不受影响 <!-- comet-task:2f4c1dfe-6cdb-426b-9a80-64c032e10192 -->

## 3. 数据库初始化接入主进程

- [x] 3.1 实现 `openDatabase()`：从 `app.getPath('userData')` 拼 `jx3-ledger.db`、开 WAL、开外键、跑迁移、导出 `close()`；启动后实测 `%APPDATA%\jx3-ledger\jx3-ledger.db` 生成，六表 + `schema_migrations` 齐全 <!-- comet-task:5cf4ac5a-f3c2-42c6-8dbe-40c922f4bf92 -->
- [x] 3.2 初始化失败降级：`whenReady` 先建窗口再 try/catch 初始化，`AppInfo` 扩展 `database: { ready, error }`；把库文件设为不可写后启动，窗口正常显示，渲染进程读到 `ready: false` + `unable to open database file` <!-- comet-task:43f03178-458a-4965-b336-afcbc5e47d06 -->
- [x] 3.3 建 `vitest.config.ts`（node 环境）并加 `test` / `test:watch` 脚本，`npm test` 9 个用例全绿 <!-- comet-task:6c594e82-fb76-4054-9808-72f118db1b28 -->
- [x] 3.4 更新 `src/main/database/README.md`：记录文件职责、N-API 10 与 Electron 版本要求、userData 钉死原因、加迁移步骤 <!-- comet-task:895a26ad-ee2f-4e25-a3a3-5c60ce0a92e0 -->

## 4. 占位图标与打包链路

- [x] 4.1 生成 256×256 占位图标并组装为 `build/icon.ico`（单帧 PNG 嵌入 ICO 容器），ICO 头与视觉均校验通过 <!-- comet-task:aca8c734-e00b-41c2-8fec-2c456c3d9ee8 -->
- [x] 4.2 `electron-builder.yml` 接入 `directories.buildResources: build` 与 `win.icon`，exe 图标非默认、版本信息为「剑网三副本账本 / 0.1.0 / xnyf」 <!-- comet-task:4587b4eb-f7e9-4c78-9cd5-919d274df9f9 -->
- [x] 4.3 `npm run build:win` 产出 NSIS 安装包（95.54 MB），`release\win-unpacked\jx3-ledger.exe` 启动后窗口正常、数据库 `ready: true`、`win32-x64.node` 位于 asar 外 <!-- comet-task:cfc94ba7-f6e7-4ff2-b83d-073b92dc13c4 -->

## 5. 集成验证

- [x] 5.1 一次性跑 `npm run type-check`、`npx eslint .`、`npm test`、`npm run build`，四项全部通过且无新增报错 <!-- comet-task:7043ce37-8ca8-47e0-a0e2-06bfe12d3d9c -->
- [x] 5.2 对照 `specs/local-persistence/spec.md` 逐条走查场景，结果与 3 处设计偏离记入 `walkthrough.md` <!-- comet-task:c4875cf4-c879-46cd-bb77-b8af8423bb90 -->

## Workflow follow-up

- 本 change 归档后，将 `.comet/`、`docs/` 与本次代码一起提交并推送到 `origin/main`。
- 归档前确认 harness 引入的未提交改动（`.gitignore`、`AGENTS.md`）已由用户处理完毕，避免混入本次交付。
