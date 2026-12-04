# 验证报告 — framework-completion

**结论：通过（附带 3 处已接受偏差）**

验证范围：`docs/openspec/changes/framework-completion` 的 4 条 requirement / 8 个场景，17 个任务，全部实测。

## 检查结果

| 检查项 | 结论 |
| --- | --- |
<!-- comet-check-results -->

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| npm run type-check | passed | tsc -p tsconfig.node.json 与 vue-tsc -p tsconfig.web.json 均 exit 0 |
| npx eslint . --ext .ts,.vue | passed | exit 0，无告警 |
| npx vitest run | passed | 2 文件 / 9 用例全通过，覆盖迁移执行器、真实建库、幂等、增量、失败回滚 |
| npm run build（electron-vite build） | passed | exit 0，out/main/migrations/001_init.sql 已搬运 |
| 启动建库 + 表结构与 PRAGMA 校验 | passed | 六表 + schema_migrations，journal_mode=wal，foreign_keys=1，库位于 %APPDATA%\\jx3-ledger |
| 渲染进程读取 database 状态（正常） | passed | CDP 求值 electronAPI.app.getInfo()：ready:true，userDataPath=C:\\Users\\xnyf\\AppData\\Roaming\\jx3-ledger |
| 渲染进程读取 database 状态（库不可写） | passed | icacls 拒绝写后启动：窗口正常，ready:false，error='unable to open database file'，原文件完好 |
| npm run build:win | passed | 产出 NSIS 安装包 95.54 MB，exe 版本信息与图标正确 |
| 打包产物启动 + asar 外原生模块 | passed | release\\win-unpacked\\jx3-ledger.exe 窗口正常，database ready:true，win32-x64.node 在 app.asar.unpacked |
| Electron 内原生模块加载（31 vs 36 对照） | passed | Electron 31 在 new Database() 硬崩（0xFFFF7003）；Electron 36.9.5 建表查询正常 |

<!-- /comet-check-results -->

## 验收对照

### Requirement：库文件位置固定且与安装路径无关

- 场景「首次启动确定库文件位置」：通过。首启后库位于 `C:\Users\xnyf\AppData\Roaming\jx3-ledger\jx3-ledger.db`，项目目录与安装目录内均无 `.db` 文件。
- 场景「换安装位置后数据仍在」：通过。同一份库分别由「项目目录 `electron out/main/index.js`」与「`release/win-unpacked/jx3-ledger.exe`」启动，渲染进程读到的 `userDataPath` 均为 `C:\Users\xnyf\AppData\Roaming\jx3-ledger`。

### Requirement：首次启动自动建表

- 场景「空库首次初始化」：通过。`sqlite_master` 中 `characters`、`raids`、`raid_loot`、`raid_accounts`、`import_logs`、`edit_logs` 六表齐全，`foreign_keys = 1`。
- 场景「启用 WAL 日志模式」：通过。`journal_mode = wal`。

### Requirement：迁移执行幂等

- 场景「连续两次启动不重复迁移」：通过。累计十余次启动（dev + 打包）后 `schema_migrations` 仍只有 1 条 `001_init`。
- 场景「追加迁移只跑新增部分」：通过。`tests/migrations.test.ts` 覆盖 `002_*` 增量场景。

### Requirement：初始化失败时降级而非崩溃

- 场景「库文件被其他进程锁定」：通过（以不可写模拟）。`icacls` 拒绝写权限后启动，窗口正常显示，渲染进程读到 `database:{ready:false,error:"unable to open database file"}`，原库文件未被删除或覆盖。
- 场景「迁移脚本执行报错」：通过。单测断言事务回滚、无版本记录、无残留半成品表。

## 集成审查结论

审查方式：自查（本环境无独立 reviewer 通道，`reviewMode: standard` 的独立审查项降级为自查 + 实测证据，此限制已向用户说明）。

- 主进程启动顺序正确：`app.setName` / `app.setPath('userData')` 在 `requestSingleInstanceLock()` 之前，单实例锁与库路径用的是同一个目录。
- 失败隔离正确：`initDatabase()` 只记录状态并 `console.error`，不抛出、不退出；窗口先建后初始化，库坏了也不白屏。
- 迁移执行器事务边界正确：每条迁移单独包 `db.transaction()`，失败回滚并关闭句柄，不留半开连接。
- 打包链路正确：`better-sqlite3` 走 `external`，`asarUnpack` 生效（`app.asar.unpacked/.../win32-x64.node` 存在），`npmRebuild: false` 与 N-API 预编译一致。
- 无泄露面扩大：本次未新增 IPC 频道，`AppInfo.database` 只是既有频道的字段扩展。

## 已接受偏差

1. **Electron 31 → 36.9.5**：better-sqlite3 13.x 预编译为 `NAPI_VERSION=10`（需 Node ≥ 22），Electron 31 内置 Node 20.18 一加载就硬崩。降级 better-sqlite3 不可行（11/12 为 node-ABI 预编译，必须 electron-rebuild，本机无 VS 编译器）。
2. **`npmRebuild: false`**：原任务写 `true` + `install-app-deps`，实测在无 C++ 编译器的机器上失败；改走 N-API 预编译。
3. **userData 路径显式钉死**：否则 dev 落到 `%APPDATA%\Electron`、打包落到 `%APPDATA%\jx3-ledger`，同一用户两套库。

以上三项均在 `walkthrough.md` 与 `src/main/database/README.md` 留档。

## 遗留风险（不阻塞本 change）

- 「独占锁」场景用不可写模拟替代，真实锁冲突（另一进程长期占用）未实测；M2 接入常驻进程时补。
- `better-sqlite3` 的 8 个平台 prebuilds 全部进包，约 20 MB 冗余，未做裁剪。
- `winCodeSign` 符号链接问题仍靠 `signAndEditExecutable: false` + rcedit 绕过；长期方案（启用开发者模式或升级 electron-builder）待定。
- `rcedit` 作为 devDependency 进入构建链，取舍已记录在 `scripts/package-win.mjs` 注释中。

## 证据索引

- 代码：`src/main/database/{index,connect,migrator,runtime}.ts`、`src/main/index.ts`、`src/main/window.ts`、`src/shared/types.ts`
- 迁移：`src/main/database/migrations/001_init.sql`
- 测试：`tests/migrations.test.ts`、`tests/database.test.ts`、`vitest.config.ts`
- 构建：`electron.vite.config.ts`（external + copy-sql-migrations）、`electron-builder.yml`（files 白名单 / asarUnpack / npmRebuild false / icon）
- 脚本：`scripts/generate-icon.mjs`、`scripts/package-win.mjs`
- 产物：`build/icon.ico`、`release/剑网三副本账本-0.1.0-x64-setup.exe`（95.54 MB）、`release/win-unpacked/`
