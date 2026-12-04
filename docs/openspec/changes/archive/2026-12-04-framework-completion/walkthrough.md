# Walkthrough — framework-completion

逐条对照 `specs/local-persistence/spec.md` 的六个场景，记录实测方式与结果。

## 场景走查

| # | 场景 | 实测方式 | 结果 |
| --- | --- | --- | --- |
| 1 | 首次启动确定库文件位置 | 清空 `%APPDATA%\jx3-ledger\jx3-ledger.db*` 后启动 dev 构建，再启动打包产物 | 通过：库生成在 `C:\Users\xnyf\AppData\Roaming\jx3-ledger\jx3-ledger.db`，项目/安装目录内无 `.db` 文件 |
| 2 | 换安装位置后数据仍在 | 同一份库分别由「项目目录下 `electron out/main/index.js`」与「`release/win-unpacked/jx3-ledger.exe`」启动，读取 `userDataPath` | 通过：两种启动方式 `userDataPath` 完全一致，打包产物读到的是同一文件（`ready: true`） |
| 3 | 空库首次初始化 | 首启后只读打开库，枚举 `sqlite_master` | 通过：`characters`、`raids`、`raid_loot`、`raid_accounts`、`import_logs`、`edit_logs` 六表齐全，`foreign_keys = 1` |
| 4 | 启用 WAL 日志模式 | 同上，读 `journal_mode` | 通过：`wal` |
| 5 | 连续两次启动不重复迁移 | 累计十余次启动（dev + 打包）后查 `schema_migrations` | 通过：仍只有 1 条 `001_init` |
| 6 | 追加迁移只跑新增部分 | 单测 `tests/migrations.test.ts` 注入 `002_*` 场景 | 通过 |
| 7 | 库文件被其他进程锁定 | 用 `icacls` 对库文件拒绝写权限模拟不可写状态后启动 | 通过：窗口正常显示，渲染进程 `getInfo()` 返回 `database: { ready: false, error: 'unable to open database file' }`，库文件仍在 |
| 8 | 迁移脚本执行报错 | 单测注入报错迁移，断言事务回滚且无版本记录、无残留半成品表 | 通过 |

场景 7 用的是「文件不可写」而非「独占锁」，两者都落在 `SQLITE_CANTOPEN` 降级分支上；独占锁场景在真实使用中只会出现在另一进程长期占用时，M2 接入驻留时再补真实锁测试。

## 与批准设计的偏离（3 处，均已实测确认）

1. **Electron 31 → 36.9.5**。设计假设 better-sqlite3 预编译在任何 Electron 上都能用。实测：13.x 预编译是 `NAPI_VERSION=10`，Electron 31（Node 20.18，最高 N-API 9）加载即硬崩——`new Database()` 直接杀进程，退出码 `0xFFFF7003`，没有可读错误。升级到 Electron 36.9.5（Node 22.19）后建库、查询、事务全部正常。降级 better-sqlite3 不可行：11/12 是 node-ABI 预编译，必须 `electron-rebuild`，而本机没有 VS 编译器。
2. **不需要 `npmRebuild`**。原任务写的是 `npmRebuild: true` + `install-app-deps`，实测在没有 C++ 编译器的机器上会 `gyp ERR! find VS`。既然走 N-API 预编译，保持 `false` 即可，`asarUnpack` 仍然必要。
3. **userData 路径显式钉死**。原实现依赖 `app.getName()`，dev 模式落到 `%APPDATA%\Electron`，打包后落到 `%APPDATA%\jx3-ledger`，同一用户两套库。现改为启动早期 `app.setName('jx3-ledger')` + `app.setPath('userData', …)`。

## 附带修复

- `scripts/package-win.mjs` 的 rcedit 导入：4.0.1 的 CommonJS 导出是函数本身，`import { rcedit }` 在 ESM 下会报 `Named export not found`，改为默认导入并兼容 `.rcedit` 字段。
- `runtime.ts` 初始化失败时补 `console.error` 打印堆栈：界面只显示一句错误，排障需要完整现场。
- 安装包体积从 88.25 MB 增加到 95.54 MB（Electron 31 → 36），`win32-x64.node` 仍在 asar 外。

## 复跑命令

```bash
npm run type-check && npx eslint . --ext .ts,.vue && npm test && npm run build
npm run build:win
```
