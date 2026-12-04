# 设计讨论摘要 — framework-completion

## 已确认（用户选定）

- 迁移执行器：**自研约 60 行**，读 `migrations/*.sql` 按文件名排序、`schema_migrations` 记版本、每条迁移单独包事务。不引入 drizzle-kit —— 避免与 `001_init.sql` 形成两份表结构真相。
- 测试范围：**仅主进程（vitest node 环境）**，覆盖迁移执行、幂等、失败回滚、库文件位置。不引 jsdom / @vue/test-utils，等 M2 有真实界面再扩。

## 已定（只有一种合理做法，无需选择）

- 数据库驱动 better-sqlite3：Electron 31 内置 Node 20 无 `node:sqlite`；sql.js 是 WASM，持久化与事务语义更弱。
- 原生模块走 `electron-builder install-app-deps`（`npmRebuild: true`），不单独跑 `@electron/rebuild`，避免与打包目标版本脱节；`asarUnpack` 放行 `**/node_modules/better-sqlite3/**`。
- 失败降级只扩 `app:get-info` 返回体的 `database: { ready, error }`，不新增 IPC 频道、不动 preload 契约。
- 占位图标用单帧 PNG 拼 ICO 容器（Vista+ 支持），不引入 `sharp` / `png-to-ico`。
- 打包验证以 `release/win-unpacked/jx3-ledger.exe` 能启动并建库为准，不走安装向导。

## 关键风险

- better-sqlite3 若无匹配 Electron 31 ABI 的预编译包 → 回落本地编译需 VS Build Tools；此时记录为环境前置条件，不擅自换驱动。
- `.node` 被打进 asar → `MODULE_NOT_FOUND`；靠 `asarUnpack` + unpacked 实跑验证兜住。
- electron-vite 把 better-sqlite3 打进 bundle → 必须在 main 的 `rollupOptions.external` 排除。
- Windows 下临时库文件句柄未释放 → 每个测试独立文件 + 显式 `close()`，清理失败不计失败。

## Spec Patch

无。用户所选两项与已批准的 `specs/local-persistence/spec.md` 一致，行为要求不变。

## 状态

待用户确认设计方案（Design Wait），确认后写入 design.md 并提交 `complete-design`。
