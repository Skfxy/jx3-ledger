# database 层（骨架）

当前状态：**只有表结构，没有访问代码**。这是刻意的——按 `doc/plan.md`，数据层在 M1 接入。

## 已有的东西

- `migrations/001_init.sql`：完整表结构，与 `doc/plan.md` 第 4 节一一对应
- `index.ts`：连接入口的占位，暴露类型与"未实现"错误，避免有人误以为已经能查库

## M1 要补的

1. 依赖：`better-sqlite3` + `electron-rebuild`（原生模块，ABI 必须与 Electron 版本匹配）
2. `index.ts` 里建立连接、执行迁移、开启 WAL 与外键
3. 每个聚合根一个文件：`characters.ts` / `raids.ts` / `loot.ts` / `accounts.ts` / `imports.ts` / `edits.ts`
4. 所有写操作走事务；跨表写入（raid + loot + accounts）必须包在同一个事务里

## 为什么现在不装 better-sqlite3

它是原生模块，装完必须 `electron-rebuild` 才能被 Electron 加载。框架阶段先不引入，避免 npm install 阶段就卡在编译上；等 M1 真正写查询时一次性接入，那时也正好需要写迁移执行逻辑。

## 迁移规则

- 文件名 `NNN_描述.sql`，数字递增
- 已提交的迁移文件不得修改，结构变更一律新增文件
- 迁移执行器要记录已执行版本（可用 `PRAGMA user_version`）
