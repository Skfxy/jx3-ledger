# 茗伊插件金团记录数据格式

> 版本：v3.0（源码校正版）
> 更新：2026-12-04
> 依据：茗伊插件开源仓库 `cattenblue/MY` 的 `MY_GKP` 模块源码，而非界面观察
> 适用范围：数据采集层（`src/main/services/gkp-*`）的唯一事实来源

---

## 0. 这份文档与旧版的差异（重要）

旧版 v2.0 由"看界面 + 推测"写成，有四处会直接导致功能做歪：

| 旧版说法 | 实际情况 | 后果 |
|---|---|---|
| `.jx3dat` 是结构化数据文件 | **GBK 编码的 Lua table 纯文本**，无文件头 | 按 UTF-8 读会全是乱码 |
| `GKP_Record` 只有 7 个字段 | 实际有 17 个，含物品名、品质、来源 BOSS | 会误判"掉落只能靠聊天记录" |
| 数据都在 `gkp/*.jx3dat` | 进行中的记录固定叫 `current.gkp.jx3dat`，**结束时被归档改名** | 错过"归档即结算"这个最可靠信号 |
| 金额正负只说明收支 | 还附带 `szPlayer='System'` 表示系统收支、`bSystem` 表示系统金团同步 | 个人工资会被算高 |
| `.jx3dat` 一定是 GBK Lua 纯文本（v3.0 的假设） | 真机 `current.gkp.jx3dat` 只有 97 B，GBK 解码是乱码、不含 `return`/`GKP_`；落盘至少三种容器：裸文本 / KData / Binary | 直接 `iconv-lite` + `luadata` 会全线判失败，校验项永远红 |

---

## 1. 源码依据（本文件所有结论的出处）

| 文件 | 提供了什么 |
|---|---|
| `MY_GKP/src/MY_GKP_DS.lua` | 数据结构定义 `GetClearData()`、字段读取、`GetAuctionPlayerSum` / `GetPaymentPlayerSum` 的统计口径 |
| `MY_GKP/src/MY_GKP_MI.lua` | `current.gkp` 路径、`NewDS()` 的归档命名、`MoneyUpdate` 记账、`SyncSystemGKP` 字段构造、`LOADING_END` 进本提示 |
| `MY_GKP/src/MY_GKP_UI.lua` | 各字段在界面上的渲染方式，反证字段真实存在（`szName` / `nQuality` / `szNpcName` / `dwForceID`） |
| `MY_GKP/src/MY_GKP.lua` | `GetHistoryFiles()` 的历史文件名匹配正则、`gkp.cfg.jx3dat` 配置迁移逻辑 |

仓库：https://github.com/cattenblue/MY/tree/master/MY_GKP/src

---

## 2. 文件位置

### 2.1 源码可确定的部分

茗伊用 `X.PATH_TYPE.ROLE` 定位，金团记录位于**角色数据目录**下的：

```
<角色数据目录>/userdata/gkp/
```

### 2.2 路径必须由用户提供

**这是本项目的核心前提之一：程序不猜测游戏安装路径。**

剑三的安装形态太多（正式服、怀旧服、Wegame 客户端、绿色免安装、装在移动硬盘），任何自动探测都只会在开发者机器上凑巧成立。因此：

- 首次启动由用户通过系统目录选择框指定游戏根目录
- 程序只对用户选定的目录做**校验**，不做跨盘搜索
- 可添加多个游戏目录（同时装了正式服和怀旧服时）
- 路径存放在用户配置中，不硬编码

用户选定后，程序在其下按下列层级定位（各层命名存在版本差异，校验器需容错）：

```
<用户指定的游戏根目录>
├── bin
│   ├── zhcn_hd\interface\MY#DATA\<角色目录>\userdata\gkp\   -- HD 重制版
│   └── zhcn\interface\MY#DATA\<角色目录>\userdata\gkp\      -- 经典版
```

`<角色目录>` 可能是纯角色名，也可能带区服前缀（如 `梦江南@柳风骨`）。

**校验器允许用户选错层级**：玩家很可能直接选中 `interface`、`bin` 甚至 `MY#DATA`。校验器需在所选目录的上下 2 层内探测 `MY#DATA`，命中则自动纠正并告知"已定位到 `<路径>`"，而不是直接报错。

详细校验流程见 `architecture.md` 第 0 节。

---

## 3. 文件名规则

### 3.1 进行中

```
userdata/gkp/current.gkp.jx3dat
```

固定文件名，恒定被覆盖。**游戏运行期间它一直被改写**，直接读有读到半截的风险。

### 3.2 归档（结算快照）

玩家点"清空记录"或新一场开始时，`MY_GKP_MI.NewDS()` 会把当前数据复制成归档文件，然后清空 current：

```
userdata/gkp/YYYY-MM-DD-HH-mm-ss[_序号]_<副本地图名>.gkp.jx3dat
```

命名由 `X.FormatTime(ds:GetTime(), '%yyyy-%MM-%dd-%hh-%mm-%ss')` + 可选 `-<i>` 去重序号 + `_` + `GKP_Map` 拼成。

`MY_GKP.lua` 的 `GetHistoryFiles()` 用正则回溯解析，说明历史版本还存在不带序号、甚至不带时分秒的老格式：

```
^(%d+)-(%d+)-(%d+)-(%d+)-(%d+)-(%d+)-(%d+).-%.gkp%.jx3dat$   -- 带序号
^(%d+)-(%d+)-(%d+)-(%d+)-(%d+)-(%d+).-%.gkp%.jx3dat$          -- 不带序号
^(%d+)-(%d+)-(%d+)%.gkp%.jx3dat$                             -- 仅日期
```

**解析器三种都要能吃下**，并从文件名回填 `started_at` 与 `dungeon_name`（文件名里的地图名比文件内 `GKP_Map` 更贴近玩家习惯，两者同时保存）。

### 3.3 为什么"归档文件出现"是最强信号

- 不依赖聊天频道解析（聊天记录会被玩家屏蔽、会滚屏、格式随版本变）
- 不依赖 OCR（不需要截图）
- 是插件自己的确定性行为：**一场结束 = 一个归档文件诞生**

因此结算触发策略定为：**监听 `gkp/` 目录新增 `*.gkp.jx3dat`（且非 `current`）→ 触发一次场次结算**。详见 `architecture.md`。

---

## 4. 编码与解析链路

真机证据（2026-12-08 报告）：`current.gkp.jx3dat` 97 B，GBK 解码是乱码，不含 `return` / `GKP_` 任何标识。所以第一件事不是解码，是**判容器**。

```
Buffer（原始字节）
  → 按字节头判容器：Binary（Lua 序列化）/ KData（KD 头 + CRC + LZF）/ 裸文本
  → 解包（KData 的 payload 可能又是一层 Binary 或文本，最多套 2 层）
  → iconv-lite 按 GBK 解码为 UTF-8 字符串
  → 去掉可能存在的 BOM / `return` 前缀
  → luadata.unserialize(text, { dictType: 'object' })
  → normalize() 逐字段校验（类型错误、缺字段、nil 一律降级）
```

要点：

- **GBK，不是 UTF-8**。剑三全系插件文本均为此编码。误判会得到 `锟斤拷` 之类乱码。
- **先判容器再解码**。把 `KD` 头或二进制字节喂给 `iconv-lite`，得到的是一份"看起来正常"的乱码，后面全盘皆错。
- 文件内可能带 `return` 前缀（Lua 代码风格），解析前必须剥离——`luadata` 不认它，会当成全局变量直接抛错。
- 解析库选 `@jx3box/jx3-luadata`（MIT，jx3box 官方组织）。它是 `luadata` 序列化器的封装，外加 KData / Binary 解包；`dist` 只有 18 KB，运行时不需要 wasmoon。
- 该库的 `readKData` / `readBinary` / `isKData` / `isBinary` 内部用 `buffer.buffer` 取底层 ArrayBuffer，**忽略 byteOffset**。Node 的 Buffer 常是内存池的一段，必须先复制成独立 `ArrayBuffer` 再传进去，否则读到池子开头、解析出垃圾而不报错。
- 解析失败不能抛到用户面前：落库一条 `parse_error` 记录，UI 上标"待人工确认"，原始文件仍留档。

---

## 5. 数据结构：顶层

```lua
{
  GKP_Map     = '决战天策府',   -- string  副本地图名，可为 ''
  GKP_Time    = 1693036800,     -- number  本场开始时间戳（秒）
  GKP_Record  = { ... },        -- table   拍卖/掉落记录
  GKP_Account = { ... },        -- table   收支记录
}
```

`GetClearData()` 的默认值即空表，说明**四个字段都可能缺失**，读取时必须给默认值。

---

## 6. `GKP_Record`：拍卖与掉落记录

一条记录 = 一次成交（谁、买了什么、多少钱、从哪个 BOSS 掉的）。

| 字段 | 类型 | 必有 | 说明 |
|---|---|---|---|
| `key` | string | 是 | 唯一标识。手动记录为 UUID，系统金团同步为 `nBiddingInfoIndex,dwItemTabType,...` 拼接串 |
| `szPlayer` | string | 是 | 买家角色名 |
| `nMoney` | number | 是 | 成交价（金）。**负数表示补贴/罚款支出**，不是拍卖收入 |
| `szName` | string | 否 | **物品名**。手动记录可能没有 |
| `nQuality` | number | 否 | 物品品质（1 白 … 5 橙）。用于判断稀有掉落 |
| `szNpcName` | string | 否 | **掉落来源**（BOSS/NPC 名）。系统同步的记录会填，手动记录可能为空串 |
| `dwForceID` | number | 否 | 买家门派 ID。可用于团队构成统计 |
| `nTime` | number | 是 | 成交时间戳（秒） |
| `dwTabType` | number | 否 | 物品表类型，配合 `dwIndex` 定位物品 |
| `dwIndex` | number | 否 | 物品表索引。**注意语义复用**：`bSystem && dwIndex === 0` 时表示"系统同步来的追加投币"，用于冲抵欠款 |
| `nVersion` | number | 否 | 物品版本 |
| `nStackNum` | number | 否 | 堆叠数量 |
| `nBookID` | number | 否 | 书籍类物品的 bookID |
| `nUiId` | number | 否 | **物品 UI ID。`0` 表示"非物品的手动记录"**（如直接记一笔罚款） |
| `dwDoodadID` | number | 否 | 掉落物 ID |
| `bDelete` | boolean | 否 | 软删除。**必须过滤** |
| `bSystem` | boolean | 否 | 来自游戏系统金团面板的同步记录 |
| `bSync` | boolean | 否 | 来自队友的同步记录 |
| `bEdit` | boolean | 否 | 被手动编辑过 |

### 6.1 统计口径（照抄插件源码，别自己发明）

`GetAuctionPlayerSum()`：

- 只统计 `not bDelete` 的记录
- `nMoney > 0` → 计入该玩家**拍卖支出**（`tIncome[player]`）
- `nMoney < 0` → 计入**补贴**（`tSubsidy[player]`）
- 若 `bSystem && dwIndex === 0` 且该玩家有欠款，先冲抵欠款再计收入

`GetAuctionSum()` 返回 `(拍卖总收入, 补贴总额)`；界面上"实发工资" = 两者相加。

---

## 7. `GKP_Account`：收支记录

一条记录 = 一次金钱变动（交易、工资发放、系统奖励）。

| 字段 | 类型 | 必有 | 说明 |
|---|---|---|---|
| `key` | string | 是 | 唯一标识 |
| `szPlayer` | string | 是 | 交易对方角色名。**值为 `'System'` 表示系统来源**（卖店、任务奖励等），不是玩家 |
| `nGold` | number | 是 | 金额。**正 = 收到，负 = 支出**（单位：金） |
| `nTime` | number | 是 | 时间戳（秒） |
| `dwMapID` | number | 否 | 金钱变动时所在地图 ID。可用于判断"这笔钱是否发生在本副本内" |
| `dwForceID` | number | 否 | 对方门派 ID |
| `bDelete` | boolean | 否 | 软删除，必须过滤 |
| `bSystem` | boolean | 否 | 系统金团同步产生 |

### 7.1 记账时的过滤规则

`MoneyUpdate()` 里的三条闸门，采集时同样适用：

1. `|nGold| < 1` 不记（不足 1 金忽略）
2. `szPlayer === 'System'` 且用户未开启"记录系统变动"时忽略
3. `szPlayer === 'System'` 且 `nGold < 10` 时忽略（过滤零星掉落卖店）

系统开关状态存在角色的 `userdata` 配置里（`MY_GKP` 模块 `bMoneySystem`），本项目**以自己在设置页的开关为准**，不解析插件配置。

---

## 8. 写入本体数据库的映射与幂等

### 8.1 幂等唯一键（最重要的一条规则）

```
import_key = sha1(源文件绝对路径 + '|' + GKP_Time + '|' + 记录 key)
```

- 同一归档文件被多次扫描 → 命中已有 `import_key` → 跳过
- 归档文件被玩家改名/移动 → 路径变化会产生重复，故**同时保存内容指纹** `content_hash = sha1(解码后全文)`，两者任一命中即视为已导入
- `current.gkp` 不做增量入账（它随时会变），只在归档时一次性结算

### 8.2 字段映射

| 茗伊 | 本项目 | 说明 |
|---|---|---|
| `GKP_Map` / 文件名中的地图 | `raids.dungeon_name` | 文件名优先，两者都存 |
| `GKP_Time` | `raids.started_at` | 秒 → 本地时间 |
| `GKP_Record[].szName` | `raid_loot.item_name` | 空则记 `nUiId=0` 的"手动项" |
| `GKP_Record[].nQuality` | `raid_loot.quality` | 用于稀有标记与配色 |
| `GKP_Record[].szNpcName` | `raid_loot.source_npc` | BOSS 名 |
| `GKP_Record[].szPlayer` | `raid_loot.buyer` / `raid_accounts.character_name` | |
| `GKP_Record[].nMoney` | `raid_loot.price` | 负数转 `subsidy` 类型 |
| `GKP_Account[].nGold` | `raid_accounts.amount` + `direction` | 正 → `income`，负 → `expense` |
| `GKP_Account[].szPlayer` | `raid_accounts.counterparty` | `'System'` 单独标记 |
| `GKP_Account[].dwMapID` | `raid_accounts.map_id` | 辅助判定归属 |

### 8.3 由记录推导出的场次字段

- **参与人数**：`GKP_Account` 与 `GKP_Record` 中出现过的 `szPlayer` 去重（排除 `System`）。这是**下限估计**——只花钱没记录的人不算在内。故该值标为"推断"，UI 上显示为"约 25 人"，允许手动改。
- **是否纳入记账**：`推断人数 >= 阈值（默认 10）` 或用户手动确认。
- **难度**：文件里没有，只能从 `GKP_Map` 的括号后缀（如 `（英雄）`）或用户设置里猜，识别不到就留空让用户填。

---

## 9. 异常与容错清单

| 情况 | 处理 |
|---|---|
| GBK 解码出非法字节 | 用 `iconv-lite` 的 `?` 替换模式，保留可读部分，记录警告 |
| Lua 语法解析失败 | 降级为"原始文本留档 + 待人工确认"，不阻塞其他文件 |
| `GKP_Record` / `GKP_Account` 不是数组 | 视为空表 |
| `nMoney` / `nGold` 是字符串 | `Number()` 转换，`NaN` 视为 0 并记警告 |
| 文件正在被游戏写入 | 只读快照失败则等下一轮（`awaitWriteFinish: { stabilityThreshold: 800 }`） |
| 归档文件体积为 0 或远小于正常值 | 判定为半写，跳过并等 2 秒重试一次 |
| 同一场出现两个归档（玩家重复点清空） | 以 `content_hash` 去重，保留记录数多的那个 |
| 茗伊升级改了字段名 | 所有字段访问都走 `pick(rec, 'szName', 'name')` 之类的别名层，便于一处适配 |

---

## 10. 需要真实环境验证的信息

开发机未安装游戏，以下各项**无法在开发阶段确定**，必须在用户指定目录后由"环境检测"面板采集，并把结果回填进本文件：

- [x] `MY#DATA` 下角色目录的真实命名（是否带 `区服@` 前缀）
  → 真机（2026-12-08）：30 个一级目录、29 个带 `@`；两种结构并存，`<区服>@<客户端>` 与 `<UID>@<客户端>/<角色>`。
- [x] 是否存在账号 UID 这一层
  → 是。`198158383609986661@zhcn_hd/素霏`、`198158383609986661@zhcn_hd/一坨稀粑粑@隐归`。
- [x] `current.gkp.jx3dat` 在真实文件里的完整字段（是否有源码之外的额外字段）
  → **不是纯文本**：97 B，GBK 乱码，无 `return` / `GKP_`。解析前必须判容器（见 §4）。
- [x] 一次真实归档的确切文件名
  → `2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat`（9.0 KB）。
- [ ] 心法是否有任何本地落盘痕迹（聊天记录 / 战斗统计文件内的字段名）
- [ ] 游戏运行时 `current.gkp` 的写入频率（决定监听防抖参数）
  → 首次采样时游戏未在记录（最近写入在 62 分钟前），未取到；下次打本时点一次「生成检测报告」即可。

**实现对策**：这些项不做成开发期一次性脚本，而是做成产品内置的「环境检测」功能（设置页），用户点一下即输出一份诊断报告（目录结构、样本字段、文件大小、写入频率、解析结果）。理由：

1. 开发机没有游戏，脚本写法只能是猜
2. 用户环境千差万别，诊断能力本身就应该是产品的一部分
3. 后续用户报"识别不到"时，让他导出一份诊断报告，比来回问十句有效

**现状（E01-S4 已实现）**：设置页 → 环境检测 → 生成报告，落盘在 `%APPDATA%\jx3-ledger\reports\env-report-<时间戳>.txt`，页面可直接复制全文。报告按上面六项逐条给出证据与结论，第【8】节就是回填清单；拿到真机报告后把本节六项打勾并补上实测值即可。

---

## 附录：参考链接

- 茗伊插件仓库：https://github.com/cattenblue/MY
- 金团数据源：https://github.com/cattenblue/MY/blob/master/MY_GKP/src/MY_GKP_DS.lua
- 金团主实例：https://github.com/cattenblue/MY/blob/master/MY_GKP/src/MY_GKP_MI.lua
- 金团界面：https://github.com/cattenblue/MY/blob/master/MY_GKP/src/MY_GKP_UI.lua
- `.jx3dat` 解析库说明：https://www.jx3box.com/tool/74589
- 本项目实际使用的解析库：https://github.com/JX3BOX/jx3-luadata （`@jx3box/jx3-luadata`，MIT）
- KData 格式文档：https://github.com/JX3BOX/jx3-unpkg/blob/master/docs/数据交互/jx3dat格式.md
