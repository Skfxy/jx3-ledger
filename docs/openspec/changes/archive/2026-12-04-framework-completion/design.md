---
comet_change: framework-completion
role: technical-design
canonical_spec: openspec
archived-with: 2026-12-04-framework-completion
status: final
---

# Design

## Context

现状：`src/main/database/index.ts` 只有一个抛错的 `openDatabase()` 占位，`migrations/001_init.sql` 已写好六表 DDL 但从未被执行过；`electron-builder.yml` 里 `npmRebuild: false`、`asarUnpack` 只覆盖 `resources/**`；项目没有任何测试脚本或 vitest 配置；`build/` 目录不存在，打包用的是 Electron 默认图标。

约束：主进程是 CJS + electron-vite 打包，renderer 是 Vue 3；应用纯本地不联网；六表 schema 的语义已由 `doc/data-format.md` 与 `doc/decisions.md` 定稿，本次不得改动；Electron 版本锁在 31（Node 20 ABI）。

动机见 `proposal.md`，行为要求见 `specs/local-persistence/spec.md`。

## Goals / Non-Goals

**Goals:**

- 数据库从"占位抛错"变成启动即可用，且能在打包后的安装版里同样可用
- 迁移可持续追加：以后加 `002_*.sql` 不用改执行代码
- 有一键可跑的测试入口，先覆盖数据库这条最容易悄悄坏掉的链路
- 打包产物不再是默认图标

**Non-Goals:**

- 不写业务 repository（角色/场次的增删改查留到 M2）
- 不做 renderer 组件测试，vitest 只跑 node 环境
- 不做代码签名、自动更新、CI 流水线

## 方案（已与用户确认）

主进程引入 `better-sqlite3`；`openDatabase()` 从抛错占位改为真实实现——`userData` 下建 `jx3-ledger.db`、开 WAL 与外键、执行迁移、导出 `close()`。迁移执行器自研约 60 行：`schema_migrations` 记版本、按文件名排序、每条迁移包事务。原生模块走 `electron-builder install-app-deps` 并在 `asarUnpack` 放行。初始化失败只扩 `app:get-info` 返回体的 `database` 字段，不新增 IPC 频道。vitest 仅 node 环境覆盖主进程。占位图标用 PNG 帧拼 ICO。打包以 `release/win-unpacked` 启动并建库为验收点。

## Decisions

### D1 数据库驱动用 better-sqlite3，不用 node:sqlite / sql.js

Electron 31 内置 Node 20，没有 `node:sqlite`（Node 22 才有），排除零依赖方案。`sql.js` 是 WASM，数据要整库读写文件，事务与并发语义都比原生弱，排除。`better-sqlite3` 是同步 API，主进程单线程调用最省心——没有连接池、没有 Promise 包装，迁移与查询都能写成顺序代码。代价是原生模块，必须处理 ABI 与打包，这也正是本次要一次性解决的问题。

### D2 原生模块用 electron-builder 的 rebuild 链路，不手写 electron-rebuild 脚本

`npmRebuild` 从 `false` 改为 `true`，并加 `postinstall: electron-builder install-app-deps`。理由：rebuild 由 electron-builder 按它自己解析的 Electron 版本执行，和打包时的目标版本天然一致；单独跑 `@electron/rebuild` 容易和打包版本脱节。同时 `asarUnpack` 必须加上 `**/node_modules/better-sqlite3/**`，否则 `.node` 留在 asar 里加载不到。

### D3 迁移执行器自研，约 60 行，不引入 ORM / 迁移框架（用户选定 A）

用 `schema_migrations(version TEXT PRIMARY KEY, applied_at TEXT)` 记版本，启动时读 `migrations/*.sql` 按文件名排序，跳过已记录的，剩下逐条执行。`001_init.sql` 原样保留不改。

**放弃的方案**：drizzle-kit —— 迁移文件由工具生成、带 schema 差异检测，但要多维护一套 TypeScript schema 定义，与 `001_init.sql` 形成两份表结构真相；这个项目只有 6 张表且模型已定稿，抽象成本覆盖不了收益。knex 同理，且它的迁移状态表与我们的语义无差异。

版本表比 `PRAGMA user_version` 更可读，也方便以后记录校验和。

### D4 每条迁移单独包事务

`db.transaction(sql)` 执行，失败即回滚并停止后续迁移。SQLite 的 DDL 支持事务，不清算就浪费了——多语句 DDL 中途失败会留下半张表，比直接报错更难排查。

### D5 初始化失败不影响窗口，错误经现有 IPC 通道带出

启动顺序改为：`whenReady` → 建窗口 → 初始化数据库（try/catch）。失败时不退出进程，把 `{ ready: false, error }` 存进主进程状态，`app:get-info` 的返回体扩一个 `database` 字段，renderer 用现有 store 读。不新增 IPC 频道，避免动 preload 契约，但界面能显示"数据库不可用"而不是白屏或静默崩溃。

### D6 vitest 只开一个 node 项目，暂不上 jsdom（用户选定 A）

`vitest.config.ts` 单项目、`environment: node`、`include: ['src/main/**/*.test.ts', 'tests/**/*.test.ts']`。数据库测试用 `os.tmpdir()` 下的一次性目录建真库，测完删除。

**放弃的方案**：vitest workspace + jsdom + `@vue/test-utils` —— 现在 renderer 全是 PageShell 占位视图，没有任何值得断言的行为，写了只是形式化断言，还要额外适配 Element Plus 的 jsdom 兼容层。等 M2 有真实界面再扩，那时测试才有意义。

### D7 图标用单帧 PNG 嵌入 ICO 容器，不引入图像工具链

Windows Vista 以后的 ICO 允许直接放 PNG 数据帧。生成 256×256 PNG 后，用脚本按 ICO 头（6 字节目录 + 16 字节目录项）拼成 `build/icon.ico`，零外部依赖。以后换图标只需替换同名文件。

**放弃的方案**：`sharp` / `png-to-ico` —— 为了转一次格式引一个二进制依赖，不划算。

### D8 打包验证以"能启动并建库"为准

`npm run build:win` 出 NSIS 包后，直接运行 `release/win-unpacked/jx3-ledger.exe` 验证窗口起来、库文件被创建，不依赖走一遍安装向导。安装流程是 electron-builder 的责任，要验的是原生模块在 asar 外能否加载。

## Risks / Trade-offs

- **better-sqlite3 没有匹配 Electron 31 ABI 的预编译包** → 回落到本地编译，需要 VS Build Tools；此时先试 `npm rebuild better-sqlite3 --runtime=electron --target=31.7.7`，仍失败则记录为环境前置条件，不擅自换驱动
- **`.node` 被打进 asar 导致 `MODULE_NOT_FOUND`** → `asarUnpack` 显式放行，并在 D8 的验证里直接跑 unpacked 产物
- **electron-vite 把 better-sqlite3 打进 bundle** → 必须在 main 的 `rollupOptions.external` 里排除，否则运行时报动态 require 失败
- **Windows 上临时目录的库文件句柄未释放导致测试清理失败** → 每个测试用独立文件 + 显式 `db.close()`，清理失败不计为测试失败
- **`schema_migrations` 表与 `001_init.sql` 谁先建** → 执行器在首次运行前 `CREATE TABLE IF NOT EXISTS`，不写进 001
- **占位图标将来忘记替换** → 文件名与配置分离（`build/icon.ico`），替换不动配置

## 测试策略

- 单测（vitest，node 环境）：迁移执行、幂等（二次执行 0 条）、增量（新增 002 只跑新条）、失败回滚（注入坏迁移，事务回滚且版本未记）
- 行为验证：`npm run dev` 后确认 `%APPDATA%\jx3-ledger\jx3-ledger.db` 生成；把库设为只读后启动，确认窗口正常且界面出现错误提示
- 打包验收：`npm run build:win` 后跑 `release\win-unpacked\jx3-ledger.exe`，确认启动与建库
- 全量：`npm run type-check` / `npm run lint` / `npm test` / `npm run build` 四项同绿

## Migration Plan

1. 装依赖并跑通 `npm run dev`（数据库尚未接入，验证原生模块不影响启动）
2. 加迁移执行器与 `openDatabase()` 实现，`npm run dev` 确认库文件生成
3. 接 vitest 与冒烟测试，`npm test` 通过
4. 生成图标、改打包配置，`npm run build:win` 出包并跑 unpacked 验证
5. 任一步失败即回滚该步：数据库可退回抛错占位（无业务数据，库文件可直接删）；打包配置改动独立于运行时代码，回滚不影响 dev

## Open Questions

无。图标样式属可替换素材，不构成设计分歧；安装包签名与自动更新留到发布阶段再谈。
