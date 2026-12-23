# database 层

当前状态：**连接与迁移已实现**，repository（角色 / 场次 / 掉落 / 收支的增删改查）留到 M2。

## 文件职责

| 文件 | 职责 |
| --- | --- |
| `index.ts` | Electron 相关的路径解析：`app.getPath('userData')/jx3-ledger.db`、迁移目录定位 |
| `connect.ts` | 与 Electron 无关的连接逻辑：开库、设 PRAGMA、跑迁移。可在 node 下单测 |
| `migrator.ts` | 迁移执行器：读目录、排序、逐条包事务执行、记版本 |
| `runtime.ts` | 进程级单例：启动时初始化、失败只记状态、退出时关闭 |
| `migrations/001_init.sql` | 六张业务表 |

## 为什么用 better-sqlite3 且不需要 electron-rebuild

`better-sqlite3` 13.x 使用 **N-API 预编译**（包内自带 `prebuilds/win32-x64.node` 等），N-API 二进制在 Node 与 Electron 之间 ABI 稳定，因此不需要 `electron-rebuild`。`electron-builder.yml` 里 `npmRebuild: false` 是刻意的：开启后反而会在没有 Visual Studio 编译器的机器上 `node-gyp` 编译失败。

**但 N-API 版本必须对得上**：13.x 的预编译用的是 `NAPI_VERSION=10`，要求运行内核 Node ≥ 22。Electron 31 内置 Node 20.18（最高 N-API 9），加载时不会报 `NODE_MODULE_VERSION` 这类清晰错误，而是 `new Database()` 直接把进程打死（退出码 `0xFFFF7003`、只剩一行 `crashpad_client_win.cc not connected`）。因此本项目要求 **Electron ≥ 35**（内置 Node 22）。

唯一必须做的是把原生模块放出 asar，否则运行期无法 `dlopen`：

```yaml
asarUnpack:
  - '**/node_modules/better-sqlite3/**'
```

## userData 路径

`src/main/index.ts` 在单实例锁之前显式设置：

- 开发模式：`%APPDATA%\jx3-ledger`
- 打包安装版：`<安装目录>\data`（不可写时回退 `%APPDATA%\jx3-ledger`）
- 首次从旧版升级时通过 `services/data-location.ts` 一次性迁移并校验旧数据

```ts
app.setName('jx3-ledger')
const dataPlan = resolveDataLocation({
  appDataDir: app.getPath('appData'),
  exePath: app.getPath('exe'),
  isPackaged: app.isPackaged
})
app.setPath('userData', dataPlan.root)
```

不钉的话 dev 模式 `app.getName()` 是 `Electron`（库落到 `%APPDATA%\Electron`），打包后才是产品名，同一个用户会看到两套账本库。

## 加一条迁移

1. 在 `migrations/` 新建 `002_描述.sql`（数字递增，已提交的文件不得修改）
2. 文件里**不要写** `BEGIN` / `COMMIT`，执行器已经把它包在事务里
3. 迁移脚本会被 `electron.vite.config.ts` 的 `copy-sql-migrations` 插件复制到 `out/main/migrations`，无需手工搬运
4. 跑 `npm test`，`tests/database.test.ts` 会用真实迁移目录建库校验

## 迁移规则

- 文件名 `NNN_描述.sql`，数字递增；版本号取文件名去 `.sql`
- 已提交的迁移文件不得修改，结构变更一律新增文件
- 已执行版本记在 `schema_migrations(version, applied_at)`，重复启动不会重复执行
- 任一条失败会回滚该条并抛出，已成功的历史版本保留

## 测试

```bash
npm test          # 迁移执行器 + 真实 001_init.sql 建库校验
npm run test:watch
```
