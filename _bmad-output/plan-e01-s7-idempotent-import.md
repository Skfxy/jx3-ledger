---
story: E01-S7
title: 幂等入库与启动补偿
status: built
risk: high
route: full
route_source: auto
baseline_revision: 1d0fb51
context:
  - doc/architecture.md
  - doc/data-format.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-01-directory-and-pipeline.md
---

# E01-S7 · 幂等入库与启动补偿

## 目标

同一份归档扫一百次，账上只有一条场次；工具关着的时候打的副本，下次启动能补回来。

E01-S6 已经能把字节变成 `ParsedArchive`，这一层只解决"怎么安全地写进库、怎么保证重复写不产生重复账、漏掉的怎么补"。

## 一个必须先解决的冲突

epic 写的幂等键是 `import_key = sha1(path|GKP_Time|record.key)`，而 `001_init.sql` 在 `import_logs.import_key` 上建了 **UNIQUE 索引**。两者放在一起会打架：

- 同一份归档扫 3 次 → 3 次算出同一个 `import_key` → 第 2、3 次插入直接抛 `SQLITE_CONSTRAINT`；
- 但 epic 验收 1 要求"`import_logs` 记 2 条 `duplicate`"——必须能插进去。

所以拆成两个概念：

| 概念 | 计算方式 | 用途 |
| --- | --- | --- |
| `signature` | `sha1(源文件绝对路径 + '|' + content_hash)` | 文件身份，用来判断"这份文件处理过没有" |
| `import_key` | `sha1(signature + '|' + 尝试时间戳)` | 每次尝试唯一，`import_logs` 因此能留下完整尝试历史 |

`content_hash` 也用**原始字节**的 sha1，不是解码文本的 sha1：二进制容器解开后 `text` 可能为空，几十份归档会算出同一个 `sha1('')`，`raids.content_hash` 的唯一索引会把它们全判成重复。

<frozen-after-approval>
1. 新增 `002_import_signature.sql`：`ALTER TABLE import_logs ADD COLUMN signature TEXT`；`DROP INDEX idx_import_key` 后重建为普通索引；新建 `idx_import_signature`。不改其它表结构。
2. `content_hash = sha1(文件的原始字节)`；`signature = sha1(源文件路径 + '|' + content_hash)`；`import_key = sha1(signature + '|' + 本次尝试的 ISO 时间)`。
3. 一场次一个事务：`characters` upsert → `raids` insert → `raid_loot` / `raid_accounts` 批量 insert → 汇总回写 → `import_logs` insert。任何一步抛错整体回滚。
4. 事务回滚后，在事务**外**补一条 `status='parse_error'` 的 `import_logs`（带错误信息），保证失败也留痕；这条日志自己失败只打 console，不再抛。
5. 已存在同 `content_hash` 的场次 → 不新建，写 `status='duplicate'`。
6. 冲突裁决：同角色、同地图、`started_at` 相差 ≤2 小时且 `content_hash` 不同 → 记录数（loot + accounts）少的一方置 `status='excluded'`，`note` 写「疑似与场次 #<id> 重复」；不合并明细，不加 `duplicate_of` 列。
7. 汇总口径：`income_total` / `expense_total` 只累加 `kind != 'system'` 的 `raid_accounts`；`net_total = income - expense`；`System` 收支单列，不进汇总。
8. 角色：`characters` 按 `UNIQUE(name, server)` upsert；`server` 从角色目录标签里的 `#区服` 段取，取不到写 `未知`；`role_dir` 存标签（如 `198158383609986661@zhcn_hd/素霏`）。
9. 启动补偿：异步执行，不阻塞首屏；先算字节哈希查库，命中就**不解析**；每 20 份 `setImmediate` 让出事件循环；总预算 5 分钟，超时记日志并停。
10. `current.gkp.jx3dat` 永不入库（INV-13）。
11. 数据库不是 `ready` 状态（`absent` / `readonly` / `error`）时，导入器什么都不做，只记一条日志。
12. 渲染层只通过 IPC 读账本，不在渲染层拼 SQL；账本页接真实数据，示例数据只在 `DEV && 库里没有场次` 时显示。
</frozen-after-approval>

## 与 epic 原文的偏差（四处）

**① 幂等键拆成 `signature` + `import_key`。** 见上。epic 把"文件身份"和"尝试记录"压在一个键上，与 001 的 UNIQUE 约束不能共存。拆分后两个语义都保住了，代价是多一列与一个迁移。

**② `content_hash` 用字节而非文本。** S6 的 `textHash` 对 binary 容器是 `sha1('')`，入库必撞。改为 `sha1(buffer)` 后，改名、移动、复制都能识别为同一份；S6 的 `textHash` 保留，只做诊断。

**③ 冲突关联用 `status='excluded'` + `note`，不加 `duplicate_of` 列。** 双向关联只有详情页用得上（E02），现在加列会逼着我在没有 UI 的情况下猜语义。`excluded` 的语义在统计里已经定义清楚（不计入）。

**④ 顺带把账本页接上真实数据。** epic 的 S7 只写到"补导入"，但 E01 的完成定义是"把一个真实归档变成一条场次"——不接界面就验不了验收 4。范围限定为：列表 + 四张汇总卡 + 空态，筛选/详情/编辑留给 E02。

## Code Map

| 文件 | 内容 |
| --- | --- |
| `src/main/database/migrations/002_import_signature.sql`（新增） | `signature` 列、索引调整 |
| `src/main/services/gkp-parse.ts` | `ParsedArchive` 增加 `bufferHash`（`sha1(原始字节)`） |
| `src/main/services/ledger-store.ts`（新增） | `importArchive()`（事务）/ `findRaidByContentHash()` / `listRaids()` / `getLedgerSummary()` / `recomputeTotals()` |
| `src/main/services/importer.ts`（新增） | `importSnapshot()`（watcher 用）/ `backfillArchives()`（启动补偿）/ 进度回调 |
| `src/main/services/collector.ts` | `onSnapshot` 里归档走 `importSnapshot()`，成功/失败都记日志与计数 |
| `src/main/index.ts` | 启动且库 ready 后异步触发 `backfillArchives()` |
| `src/main/ipc/ledger.ts`（新增） | `ledger:list` / `ledger:summary` / `ledger:changed` 广播 |
| `src/preload/index.ts` | 暴露 `ledgerApi` |
| `src/shared/ipc-channels.ts`、`src/shared/types.ts` | 通道常量、`LedgerRow` / `LedgerSummary` / `BackfillProgress` |
| `src/renderer/views/LedgerView.vue` | 接真实数据；mock 仅 dev 且空库 |
| `tests/ledger-store.test.ts`（新增） | 事务、幂等、冲突、汇总口径 |
| `tests/importer.test.ts`（新增） | 文件 → 入库、重复扫描、改名不新增、补偿全量、性能 |

## Design Notes

**为什么 `import_logs` 要留每一次尝试。** 这个表最常用的场景不是"查账"，而是"用户说没记上"——我要能回答"这份文件扫过几次、每次为什么跳过"。只保留最后一次会把最有用的信息冲掉。

**为什么先算哈希再解析。** 1000 份归档，解析每份 5–15 ms（还要解 LZF），哈希每份 0.1 ms。启动补偿时先 `stat + sha1` 查库，已导入的直接跳过，能把一次无意义的全量解析从十几秒压到几十毫秒。

**为什么失败日志不能写在事务里。** 事务回滚会把失败日志一起抹掉，等于"失败了却没有任何痕迹"。所以 catch 之后单独写一条，并且这条自身的失败只打 console——不能因为记不上日志再崩一次。

**为什么 `System` 不进汇总。** 系统收支（卖店、任务奖励）不是团队分配的一部分，混进 `income_total` 会让"这场赚了多少"虚高。详情与统计页需要时单列，不改汇总口径。

**为什么冲突不合并明细。** 合并需要逐条判断"这条是同一笔吗"，没有稳定 ID 只能靠 key 猜；猜错就是把两场的账搅在一起，比标一个 `excluded` 危险得多。先保留两份、标出来，让人在详情页决定——这是可逆的，自动合并不可逆。

**为什么补偿要异步且限流。** 启动时同步扫 1000 份归档，窗口会白 10 秒以上。补偿的价值是"最终补上"，不是"立刻补上"。每 20 份让出一次事件循环，首屏与用户操作优先。

## Tasks & Acceptance

任务：

1. 写 002 迁移，确认 `001` 建的老库能平滑升级（`migrations.test.ts` 加一条"从 001 升到 002"）。
2. `gkp-parse.ts` 加 `bufferHash`。
3. `ledger-store.ts`：事务写入 + 幂等 + 冲突 + 汇总。
4. `importer.ts`：快照导入 + 启动补偿 + 进度。
5. collector / main 接线；IPC 与 preload。
6. LedgerView 接真实数据。
7. 测试与四项验证。

验收（对应 epic 五条）：

1. **三次扫描**：同一归档连扫 3 次 → `raids` 只有 1 条，`import_logs` 1 条 `success` + 2 条 `duplicate`。
2. **改名复制**：把归档复制成另一个文件名再扫 → 仍不新增（`content_hash` 命中，写 `duplicate`）。
3. **事务回滚**：构造一条 `record_key` 为空且 `buyer` 超长（触发 CHECK 或 NOT NULL）的明细，让第 2 条明细插入失败 → 该场次与第 1 条明细都不留，`import_logs` 有一条 `parse_error`。
4. **补偿**：先在临时目录放 3 份归档，库为空 → 调 `backfillArchives()` → 3 条场次，`import_logs` 3 条 `success`；再调一次 → 0 新增。
5. **性能**：生成 200 份合成归档，`backfillArchives()` 全量导入 < 40 秒（按 1000 份 < 5 分钟的 KR-2.5 折算，留 3 倍余量）。

额外测试：汇总只算非 System、`excluded` 场次不计入 `listRaids()` 的汇总、`characters` 重复导入不产生第二行、`server` 从 `#电信区_梦江南@zhcn_hd` 里取到 `电信区_梦江南`。

## Verification

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run type-check`（node + web） | 通过 |
| 静态检查 | `npm run lint` | 通过，0 warning |
| 单元测试 | `npm test` | **101 passed / 12 files**（S6 基线 80，新增 21 条） |
| 构建 | `npm run build` | 通过（renderer 16.6 s） |

新增测试覆盖对照：

| 验收 | 用例 | 结果 |
| --- | --- | --- |
| 三次扫描 1 success + 2 duplicate | `ledger-store.test.ts`「同内容再导入两次」 | 通过 |
| 改名复制不新增 | `ledger-store.test.ts`「改名后的同一份内容」、`importer.test.ts`「复制改名不新增」 | 通过 |
| 事务回滚 + parse_error | `ledger-store.test.ts`「明细插入失败时整场回滚」 | 通过 |
| 补偿全量 + 二次幂等 | `importer.test.ts`「三份归档一次补进来」「200 份在 40 秒内」 | 通过（实测远低于预算） |
| 汇总只算非 System | `ledger-store.test.ts`「System 收支不进 income/expense」 | 通过 |
| 001 → 002 平滑升级 | `database.test.ts`「001 库升级到 002」 | 通过 |
| server 取值 | `ledger-store.test.ts` `serverFromLabel` 两条 | 通过 |

真实数据口径的两处补充测试：`current.gkp.jx3dat` 不导入（`scanned = 0`）、`excluded` 场次仍出现在列表但摘要计 0。

## Review Triage Log

自审发现并在本轮修掉的三处：

| # | 问题 | 处理 |
| --- | --- | --- |
| 1 | `importArchive()` 查 `import_logs.raid_id`，但 001/002 都没有这一列，任何导入都会 `SqliteError: no such column` | 改查 `id`：`signature` 只用来判「这份文件成功过没有」，`raidId` 置 null；真正的去重由 `content_hash` 承担。语义也更准——`import_logs` 记的是尝试，不是场次 |
| 2 | `database.test.ts` / `database-gate.test.ts` 断言 `schema_migrations` 只有 1 条，002 落地后必然失败 | 改为 `['001_init', '002_import_signature']`，并新增「001 老库升级后旧记录保留、`import_key` 不再是唯一索引」一条 |
| 3 | 补偿时副本在 sha1 预检阶段就被挡下，记的是 `skipped` 而非 `duplicated` | 判定正确（这是 1000 份能扫完的前提），改断言为 `skipped = 1, duplicated = 0`，并注释说明 |

遗留（不在本 story 范围）：`doc/architecture.md` §8/§11 仍按 epic 原始的 `import_key = sha1(path|GKP_Time|record.key)` 描述，与实现的 signature / attemptKey 拆分不一致，随 E01 收尾统一同步。
