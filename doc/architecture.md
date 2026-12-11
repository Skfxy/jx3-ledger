# 架构与采集管线

> 版本：v1.0
> 更新：2026-12-04
> 前置阅读：`data-format.md`（数据事实）、`plan.md` 第 4 节（表结构）

---

## 0. 前置条件：游戏路径由用户指定

采集管线的第 0 步不是监听，而是**拿到一个用户确认过的游戏目录**。没有这一步，后面全部空转。

### 0.1 为什么不做自动探测

剑三安装形态包括正式服、怀旧服、Wegame 客户端、绿色免安装版，玩家可能装在任意盘符甚至移动硬盘。开发机未安装游戏，任何探测逻辑都无法验证。静默失败比显式要求配置的伤害大得多：用户看到的是"软件不工作"，而不是"我没选对目录"。

### 0.2 配置流程

```
[1] 首次启动拦截      检测到无有效配置 → 强制进入向导，主界面可用但采集层不启动
      ↓
[2] 目录选择          dialog.showOpenDialog({ properties: ['openDirectory'] })
      ↓ 可选：若 JX3.exe 正在运行，用其 exe 所在盘符预填建议路径（仅预填，不自动采用）
[3] 定位 MY#DATA      在所选目录的上下 2 层内探测，命中即自动纠正层级
      ↓
[4] 校验              逐项检查（见 0.3），任一硬性项失败则不允许保存
      ↓
[5] 落盘              config.json: { gameDir: { id, root, dataDir, label } }
      ↓
[6] 启动采集          watcher 只监听校验通过的 gkp 目录
```

### 0.3 校验项

| 级别 | 检查 | 失败提示 |
|---|---|---|
| 硬 | 目录存在且可读 | 「目录不存在或无访问权限」 |
| 硬 | 上下 2 层内存在名为 `MY#DATA` 的目录 | 「这里不是剑网三的游戏目录，请选择包含 bin 的那一层」 |
| 硬 | `MY#DATA` 下至少有一个角色目录含 `userdata/gkp` | 「没找到茗伊插件数据，请确认已安装茗伊插件并至少登录过一次游戏」 |
| 软 | 至少一个 `.jx3dat` 能被 GBK 解码 + 解析成功 | 「找到数据文件但解析失败」——允许保存，标"待诊断" |
| 软 | 目录树可读（非只读挂载的移动硬盘） | 「检测到只读目录，自动记账将不可用」 |

**软性项失败仍然允许保存**：新装插件、还没打过本的玩家，本来就可能没有历史文件。不能因为没数据就不让人用。

### 0.4 单客户端

**只支持正式服一个客户端（旗舰 / 无界），不支持怀旧服，也不做多目录并行。** 配置结构是单值：

```typescript
interface GameDir {
  id: string
  root: string        // 用户选择的原始路径
  dataDir?: string    // 探测到的 MY#DATA 实际路径
  label: string       // 用户可命名的标签，默认「正式服」
  valid: boolean      // 五项校验是否全过；软性项没过 = 待诊断
}
```

配置落盘为 `{ version: 2, gameDir: GameDir | null }`。再次设置即覆盖、清除即置 `null`；
早期把 `gameDirs` 存成数组的配置在读取时会自动取第一条（见 `app-config.ts`）。

**为什么砍掉多客户端**：怀旧服的数据结构与正式服不同，账号与区服也互不相通，把它塞进同一个账本只会让归并和统计口径变糊；而"同时开两个正式服客户端"在实际使用里不是真实场景。少一种客户端，就少一整类"这笔账算谁的"的问题。

`bin` 下的客户端目录名不写死：定位器只认 `bin/<任意客户端>/interface/MY#DATA` 这个形状，正式服的旗舰与无界都走同一条路。

### 0.5 路径失效

启动时静默复检（只 stat，不解析）。失效时：

- 托盘图标变灰 + 气泡提示「游戏目录已失效」
- 主界面顶部横幅提示，一键进入重选
- **历史账本照常可看、可编辑、可导出**——采集停了不代表数据没了

移动硬盘拔掉、游戏重装、目录改名都会触发。这是常态，不是异常。

---

## 1. 分层

```
┌─────────────────────────────────────────────┐
│ Renderer (Vue 3)                            │  只展示，不碰文件
│   views / components / stores(Pinia)        │
└──────────────────┬──────────────────────────┘
                   │  IPC（白名单方法）
┌──────────────────┴──────────────────────────┐
│ Preload                                     │  仅 contextBridge 暴露方法
└──────────────────┬──────────────────────────┘
                   │
┌──────────────────┴──────────────────────────┐
│ Main (Node)                                 │
│  watchers  →  snapshot  →  parser           │  采集层
│  assembler →  database  →  exporter         │  业务层
└─────────────────────────────────────────────┘
                   │
        ┌──────────┴──────────┐
        │ 游戏目录（只读）     │  SQLite（可写）
        └─────────────────────┘
```

一条铁律：**数据只从下往上流，渲染层永远拿不到路径**。UI 想要"打开源文件所在目录"这种操作，也是发一个 IPC 让主进程去 `shell.openPath`。

---

## 2. 采集管线

```
[0] guard        无有效游戏目录配置 → 采集层不启动，界面显示未配置状态
      ↓
[1] watcher      监听 <用户配置的 MY#DATA>/**/userdata/gkp/
      ↓ 事件：add / change（含 awaitWriteFinish 稳定期）
[2] filter       文件名判定：current vs 归档；扩展名；体积合理性
      ↓
[3] snapshot     复制到 %APPDATA%/jx3-ledger/tmp/<uuid>.jx3dat
      ↓ 避开游戏写入锁与半写
[4] decode       iconv-lite GBK → UTF-8，剥离 BOM / return 前缀
      ↓
[5] parse        luadata → JS 对象（失败则落 parse_error）
      ↓
[6] normalize    字段别名容错、类型收敛、过滤 bDelete
      ↓
[7] dedupe       content_hash / signature 查重（详见 §8）
      ↓
[8] assemble     记录 → 场次（raids）+ 明细（loot / accounts）
      ↓ 事务写入
[9] emit         IPC 推送 renderer 刷新
```

每步的失败边界：

| 步骤 | 失败后果 | 处理 |
|---|---|---|
| 1 watcher | 不触发 | 启动时全量补扫一次，之后靠事件 |
| 3 snapshot | 拿不到内容 | 2 秒后重试一次，仍失败则记 `skipped` |
| 5 parse | 解析不出 | 记 `parse_error`，原文件留档，UI 标待确认 |
| 6 normalize | 部分字段脏 | 脏字段置空 + 记 warning，不整条丢弃 |
| 8 assemble | 无法归入任何场次 | 新建"孤立场次"标 `draft`，等用户处理 |

---

## 3. 状态机

```
        ┌───────────────┐
        │ UNCONFIGURED  │  无有效游戏目录：只跑数据库与界面，不监听任何目录
        └────┬──────────┘
  用户完成目录配置 │
        ┌──────────▼────────┐
        │   IDLE   │  ◄────────────────────────┐
        └────┬─────┘                          │
   发现 JX3.exe │                            │ 进程退出 / 5min 无文件变化
        ┌────▼─────────┐                       │
        │ GAME_RUNNING │───────────────────────┘
        └────┬─────────┘
   gkp 目录活跃 │
        ┌────▼──────────────┐
        │ CHARACTER_BOUND   │  已确定角色 + 心法
        └────┬──────────────┘
   current.gkp 有 map 且人数达标 │
        ┌────▼──────────┐
        │  RAID_ACTIVE  │  实时刷新掉落面板
        └────┬──────────┘
   归档文件出现 │
        ┌────▼──────────┐
        │ RAID_SETTLED  │  写账本，回到 CHARACTER_BOUND
        └───────────────┘
```

状态迁移的判定依据（全部来自文件，不读内存）：

| 迁移 | 依据 |
|---|---|
| UNCONFIGURED → IDLE | 用户完成目录配置且校验通过 |
| IDLE → GAME_RUNNING | `tasklist` 含 `JX3.exe` |
| → CHARACTER_BOUND | 某角色 `gkp/` 目录 mtime 最新，且 `current.gkp` 的 `GKP_Time` 在最近 6 小时内 |
| → RAID_ACTIVE | `current.gkp` 的 `GKP_Map` 非空，且去重玩家数 ≥ 阈值 |
| → RAID_SETTLED | 目录出现新的归档文件（或 `current` 的 `GKP_Map` 变化 / 进程退出，降级为待确认） |
| → IDLE | 进程消失超过 5 分钟 |

---

## 4. 触发点汇总

| 信号 | 来源 | 用途 | 可靠性 |
|---|---|---|---|
| `JX3.exe` 存在 | tasklist 轮询 | 决定是否开启监听、是否唤起窗口 | 高 |
| **聊天库出现结算行**（`chatlog_*.v2.db`） | 轮询 1.5s + `time > 游标` 增量读 | **结算入账的主动信号**（2026-12-11 起） | 高 |
| 聊天库出现拍卖 / 补贴 / 追加投币 | 同上 | 本场支出与补贴明细 | 高 |
| 在场表心跳（`dungeon_stat.v3.db`） | SQLite 只读 | 判断"现在是哪个角色"，归账 | 中 |
| 归档文件新增 | chokidar（`add`） | 仅留档，**不再入账**（容器加密） | — |
| `current.gkp` 的 mtime / `GKP_Map` 变化 | chokidar | **不再读取**（容器加密，进行中面板已废） | — |
| 战斗统计文件 | `MY#DATA/.../fight` | 心法推断、进本时间 | 中 |

原则：**高可靠信号驱动业务，低可靠信号只做旁证**。聊天库是唯一入账路径，解析失败时记诊断日志，绝不静默跳过。

---

## 5. 文件监听细节

```typescript
const watcher = chokidar.watch(gkpDirs, {
  ignoreInitial: false,          // 首次启动要补扫历史
  depth: 1,                      // 只关心 gkp/ 一层
  awaitWriteFinish: {
    stabilityThreshold: 800,     // 800ms 内体积不变才触发
    pollInterval: 120
  },
  usePolling: false,             // 网络盘才需要 true
  ignored: /(^|[\/\\])\../      // 忽略隐藏文件
})
```

**必须处理的三个坑**：

1. **同一文件多次 `change`**：游戏可能分多次写。用 `debounce(perFile, 500)` 合并，并在快照前比对 `mtime + size`。
2. **目录不存在**：游戏未安装/用户改了路径时 `chokidar` 会静默不监听。设置页改动路径后必须 `unwatch` 再 `watch`。
3. **监听层级过深**：`MY#DATA` 下角色多时文件句柄暴涨。只 watch 到 `gkp/` 目录，`depth: 1`。

---

## 6. 快照策略

```typescript
async function snapshot(src: string): Promise<string> {
  const stat = await fs.promises.stat(src)
  if (stat.size < 32) throw new Error('EMPTY_OR_TRUNCATED')

  const dst = join(app.getPath('userData'), 'tmp', `${randomUUID()}.jx3dat`)
  await fs.promises.copyFile(src, dst)
  return dst
}
```

- 用 `copyFile` 而非读取：Windows 上读被独占写的文件容易失败，复制通常仍可成功
- 复制后立刻校验体积；解析完成后删除快照，只有解析失败的才保留
- 解析成功的归档文件另存一份进 `userData/sources/`，按 `content_hash` 命名，供回溯

---

## 7. 解析与归一化

```typescript
// 别名层：茗伊升级改字段名时只改这里
const FIELD_ALIASES = {
  itemName: ['szName', 'name', 'szItemName'],
  sourceNpc: ['szNpcName', 'szSourceName'],
  buyer: ['szPlayer', 'szBuyerName'],
  price: ['nMoney', 'nPrice'],
  quality: ['nQuality']
} as const
```

- 每个字段都经过 `pick(rec, aliases)`，取不到返回 `undefined` 而不是抛错
- 数字统一 `toNumber(v): number | undefined`，`NaN`/`null`/`''` 均返回 `undefined`
- 布尔字段按 `=== true` 判定，缺失视为 `false`

**为什么要有别名层**：`MY_GKP_MI.lua` 里系统金团同步构造的 `tab` 与 LR_GKP 通道构造的 `tab` 字段名并不完全一致（一个用 `szSourceName`，一个用 `szNpcName`），真实文件里两种都可能出现。

---

## 8. 场次归并规则

一个归档文件 = 一个候选场次。归并时的判断：

| 情况 | 处理 |
|---|---|
| 无同角色、同地图、时间相近（±2h）的场次 | 新建场次 |
| 已有同 `content_hash` 场次 | 跳过（`import_logs` 记 `duplicate`） |
| 已有场次但 content_hash 不同、时间重叠 | 保留明细更多的一份，明细少的置 `status='excluded'` + `note` 说明；**不自动合并明细** |
| `current.gkp`（非归档） | 一律不入库（INV-13）：随时会被改写，只等归档落地 |

两个键的分工（001 只有 `import_key`，002 拆开）：

- `content_hash` = `sha1(归档原始字节)`，一行的身份。**不用解码后的文本**——Binary 容器解出来 `text` 是空串，全都会撞成 `sha1('')`。
- `signature` = `sha1(源文件路径 + '|' + content_hash)`，判断"这份文件处理过没有"。
- `import_key` = `sha1(signature + '|' + 尝试时间 + uuid)`，每次尝试唯一，让 `import_logs` 能留下完整历史（同一文件扫三次 = 1 success + 2 duplicate）。

汇总值计算（写 `raids.income_total` / `expense_total` / `net_total`）：

```
income_total  = Σ raid_accounts(character = 本角色, direction = income, kind != 'system')
expense_total = Σ raid_accounts(character = 本角色, direction = expense, kind != 'system')
net_total     = income_total - expense_total
```

`System` 类收支单独计入 `kind='system'`，不并入上面两项，只在详情页与统计页单列。

---

## 9. 心法推断链

```
① 战斗统计文件（MY#DATA/**/fight/*.jx3dat 或 jcl）
     └ 含角色心法字段 → 命中即定论
② 聊天记录
     └ 匹配「切换心法」「当前心法」等系统提示 + 角色名
③ 用户手动选择
     └ 前两级都失败时弹一次
```

命中后写入 `characters.school` 并 `school_confirmed=1`，此后**不再推断**（避免用户手动改过又被覆盖）。

设计要点：**推断是提示性的，不是权威的**。UI 上心法字段永远可编辑，且编辑后不触发重新推断。

---

## 10. 手动修正与追加的写入路径

两者都不走独立分支，统一走"场次 + 明细"：

```
手动追加（3.4）
  → 创建 raids(source='manual', content_hash=NULL)
  → 创建 2 条 raid_accounts（income / expense，可为 0 则省略）
  → 若角色不存在则先建 characters
  → 写 edit_logs(action='insert')

手动修正（3.3）
  → 读 before_json
  → UPDATE raids / raid_accounts
  → 重算 raid 汇总
  → 写 edit_logs(action='update')
```

**修正后不重新导入**。自动记录一旦被人工改过，就置 `status='confirmed'`，后续同一 `content_hash` 再次出现时跳过覆盖，避免"改了又被冲掉"。

---

## 11. 启动补偿

应用启动时（含崩溃重启）执行一次对账：

1. 全量扫描 `gkp/` 目录，按 mtime 从旧到新排出全部归档（`current` 排除）
2. 逐个算字节 sha1，先查 `raids.content_hash`：命中即跳过，**不解析**（1000 份里绝大多数是已导入的，解析比哈希贵两个数量级）
3. 未命中的才解析 → 事务入库
4. 每 20 份 `setImmediate` 让出事件循环；总预算 5 分钟，超了停下记日志，下次启动接着补
5. 对 `status='draft'` 且超过 24 小时未处理、也找不到对应归档的场次，提示用户确认或删除

这一步保证"工具没开的时候打的副本也不会漏"。

---

## 12. 数据安全

- 数据库位于 `%APPDATA%/jx3-ledger/ledger.db`
- 每次启动前复制一份到 `backups/ledger-YYYYMMDD-HHmmss.db`，保留最近 7 份
- 设置页提供"导出全部数据"（CSV + 数据库副本）与"从备份恢复"
- 卸载程序**不删除** `%APPDATA%/jx3-ledger`，仅提示路径

---

## 13. 性能约束

| 场景 | 目标 |
|---|---|
| 单个归档文件解析 | < 50ms |
| 1000 条账本列表渲染 | 首屏 < 300ms（虚拟滚动不必须，但要做分页） |
| 首次全量回填 100 个文件 | < 5s（顺序处理，不并发抢占 IO） |
| 常驻内存 | < 200MB |
