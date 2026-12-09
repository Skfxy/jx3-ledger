---
story: E01-S6
title: 解析与归一化
status: built
risk: high
route: full
route_source: auto
baseline_revision: 4a974e5
context:
  - doc/data-format.md
  - doc/architecture.md
  - _bmad-output/prd-jx3-ledger/tickets/epic-01-directory-and-pipeline.md
---

# E01-S6 · 解析与归一化

## 目标

把磁盘上那些 `.jx3dat` 字节变成"可以直接写进 `raids` / `raid_loot` / `raid_accounts` 的结构"，且脏数据只降级字段、不丢整条、不抛到界面。

真机报告推翻了 `data-format.md` v3.0 的一个前提：**落盘不一定是 GBK 纯 Lua 文本**。`current.gkp.jx3dat` 只有 97 B，GBK 解码后是乱码，不含 `return` / `GKP_` / `["键"]` 任何标识。所以 S6 的第一件事不是解码，是**判容器**。

## 技术选型（已在本机实测，不是推测）

新增运行时依赖 `@jx3box/jx3-luadata@0.0.6`（MIT，`github.com/JX3BOX/jx3-luadata`，jx3box 官方组织）：

| 能力 | API | 实测结果 |
| --- | --- | --- |
| 裸 Lua 表 | `luadata.unserialize(text, { dictType: 'object' })` | 中文、嵌套表、数组都正常还原；**不认 `return` 前缀**，带前缀直接抛错 |
| KData 容器 | `isKData(buf)` / `readKData(buf)` | 往返一致，返回 `{ hash, compress, sig, crc, originLength, payload }` |
| Binary 容器 | `isBinary(buf)` / `readBinary(buf, { encoding: 'gbk', dictType: 'object' })` | 往返一致；默认返回 `Map`，数组落成 0 基数字键 |

体积：`node_modules` 全部依赖 2.7 MB（含 `wasmoon-lua5.1`、`lodash`），`dist/` 只有 18 KB。**已核对 `dist/index.js` 第 2 行的 UMD 工厂只 require `luadata / iconv-lite / lodash / crc / lzfjs`，运行时不需要 wasmoon**，所以 epic 里"不做：换 wasmoon"这条依然成立。

`iconv-lite` 随该库一并安装，本项目显式声明一份（`^0.6.3`），不靠传递依赖。

<frozen-after-approval>
1. 解码顺序固定为：**先按字节头判容器**（Binary → KData → 裸文本），不是一律当 GBK 文本读。
2. 文本链路：`iconv-lite` GBK 解码（不可解码字节替换、记 warning）→ 去 BOM → 去 `return` 前缀 → `unserialize(text, { dictType: 'object' })`。
3. KData：`readKData` 取 `payload`；payload 若自身是 Binary 或文本，再走对应链路，递归上限 2 层，超出判 `container` 失败。
4. Binary：`readBinary(buf, { encoding: 'gbk', dictType: 'object' })`；Map 与"纯数字键对象"一律经 `asArray` 归一成 JS 数组。
5. 三种归档文件名（带序号 7 段 / 不带序号 6 段 / 仅日期 3 段）都要认；文件名里的时间能解析就用它回填 `startedAt`，解析不出就回落到 `GKP_Time`，两者都不可用才判失败——不猜时间。
6. `dungeonName` 用文件名里的地图名；没有才用 `GKP_Map`。记录里的 `GKP_Map` 原值始终保留在 `gkpMap` 字段，两者都存。
7. 别名层集中在 `pick(record, ...names)` 与 `pickNumber(...)`，不允许在业务分支里散写 `rec.szName || rec.name`。
8. loot：`bDelete === true` 丢弃；`nMoney > 0` → `category: 'loot'`；`nMoney < 0` → `category: 'subsidy'` 且 `price = |nMoney|`；`nMoney === 0` 时 `nUiId === 0` 记 `manual`，否则记 `loot`（`price = 0`）。
9. accounts：`bDelete` 丢弃；`|nGold| < 1` 丢弃；`szPlayer === 'System'` 且 `includeSystem` 关闭时丢弃；开启时 `nGold < 10` 仍丢弃；`direction` 由符号决定，`amount = |nGold|`；`kind` 按 `System` → `system`、其余 → `trade`。
10. 任何单字段异常只降级该字段并记一条 `warning`（含字段路径与原始值），**绝不整条丢、绝不抛异常到界面**。
11. `current.gkp.jx3dat` 不进入解析入账链路（INV-13）；`sample-parse` 检查也只挑归档文件当样本。
12. 解析结果只进内存与日志，**不入库**（入库、幂等、事务是 E01-S7）；本 story 的输出物是 `ParsedArchive` 类型 + `parseGkpBuffer()` 纯函数。
</frozen-after-approval>

## 与 epic 原文的偏差（三处，都是被真机证据推动的）

**① 增加容器层。** epic 与 `data-format.md` 假设"GBK Lua 纯文本"。真机 `current` 97 B 乱码已证伪。只在裸文本上用 `unserialize` 会在真机上直接判失败，`sample-parse` 永远红。所以引入 `@jx3box/jx3-luadata` 做容器探测与解包，文本解析仍然走它导出的同一个 `luadata` 序列化器——`data-format.md` §4 的链路本身没变，只是在最前面加了一层"打开盒子"。

**② `sample-parse` 从"嗅探"改为"真解析"。** 现在 `game-dir.ts` 的 `looksLikeLuaTable()` 只认 `return` 或 `GKP_` 字样，二进制容器一律判红——这正是用户真机第 4 项感叹号的成因。改为：取最近 5 个归档文件逐个真解析，任一成功即通过；全失败时把最后一次失败原因写进 `message`。

**③ 解析结果多带 `container` 与 `warnings`。** epic 没要求，但用户无法提供字节样本，只能靠日志定位；把"我是用什么容器打开的、丢了哪些字段"打在日志与报告里，比来回问十句有效。

## Code Map

| 文件 | 内容 |
| --- | --- |
| `src/main/services/gkp-parse.ts`（新增） | `parseGkpBuffer()` / `parseGkpFile()`：容器探测、解码、`unserialize`、别名层、归一化、warnings；`parseArchiveName()` 三种文件名 |
| `src/main/services/gkp-parse.types.ts`（新增，可并入上文件） | `ParsedArchive` / `ParsedLoot` / `ParsedAccount` / `ParseWarning` / `ParseResult` |
| `src/shared/types.ts` | 若渲染层要展示解析状态，则把 `ParsedArchive` 的只读子集放这里；否则不动 |
| `src/main/services/collector.ts` | `onSnapshot` 里对归档调 `parseGkpBuffer`，成功记 info 日志（场次名/记录数/容器/warnings 数），失败记 `logError('parse', …)` 并保留快照 |
| `src/main/services/game-dir.ts` | `sample-parse` 改用真实解析：最近 5 个归档任一成功即过；删掉 `looksLikeLuaTable` 或降级为快速预筛 |
| `src/main/services/env-report.ts` | 报告第【5】节补一行"解析样本：容器 / 四段是否齐 / 记录数 / warnings" |
| `tests/gkp-parse.test.ts`（新增） | 见 Tasks |
| `package.json` | `dependencies` 增加 `@jx3box/jx3-luadata`、`iconv-lite` |
| `doc/data-format.md` | §0 表格补"容器可能不是纯文本"；§4 链路图前加容器探测；§10 回填"current 非明文"与三种归档命名实测 |

## Design Notes

**为什么先判容器、再谈编码。** GBK 解码是"有损且不可逆"的操作：把 `KD` 头或 Binary 字节喂给 `iconv-lite`，得到的是看似正常的乱码，后续所有判断都建立在假文本上。字节头判定几乎零成本（`isKData` 比 4 字节、`isBinary` 比签名字节），先判后解，错也只错一层。

**为什么 KData 后还要再判一次。** KData 是"信封"：`payload` 里既可能是 GBK Lua 文本（茗伊早期写法），也可能是 Binary 序列化块（游戏新版）。真机没有样本，只能两种都试。递归上限 2 层，避免畸形文件把栈打穿。

**为什么必须先去 `return`。** 实测：`unserialize('return {a=1}')` 抛 `Unserialize luadata failed on pos 6: attempt to refer a non-exists global variable`——它把 `return` 当成全局变量名。去掉前缀后正常。这条写进测试，防止以后有人"优化"掉。

**为什么 Binary 要显式 `encoding: 'gbk'`。** Binary 里的字符串是原始字节 + 编码约定；不传编码会按 UTF-8 解，中文全成 `�`。这是"能解出结构但数据全废"的隐蔽坑，比直接报错更坏。

**为什么数组要单独归一。** 文本表 `{ {a=1},{a=2} }` 经 `unserialize` 直接给 JS 数组；Binary 经 `Map` 出来是 `{0:…, 1:…}`。同一个 `GKP_Record`，两条链路两种形状。`asArray()` 只在"键恰好是 0..n-1 或 1..n 连续整数"时才转数组，其余保留对象（否则会把以数字为 key 的字典误判成数组）。

**为什么文件名时间优先于 `GKP_Time`。** 玩家在界面上记得的是"昨晚八点那场"；归档文件名由插件用 `ds:GetTime()` 格式化，与结算那一刻严格对应。`GKP_Time` 是开打时间，两者都可能对，但拿文件名当 `startedAt` 更贴近用户认知，且 epic 明确要求"从文件名回填"。两个值都保留，S7 入库时可再对齐。

**为什么 `System` 过滤做成参数而不是写死。** `data-format.md` §7.1 第 2 条本身就是"用户是否开启记录系统变动"，默认值与插件一致（关）。写成 `options.includeSystem ?? false`，设置页将来接上开关即可，不改解析层。

**为什么这一层不碰数据库。** 解析是纯函数，最容易测；入库要处理 `import_key` 幂等、事务、冲突裁决，属于 S7 的复杂度。混在一起会让"到底解析错了还是入库错了"分不清——真机排障时这是最要命的信息损失。

## Tasks & Acceptance

任务：

1. 装依赖，确认 `type-check` 能解析该库的 `.d.ts`（它是 CJS + 手写 d.ts，`moduleResolution: bundler` 下需验证）。
2. 写 `gkp-parse.ts`：容器探测 → 三层解码 → `serialize/unserialize` → 别名层 → 归一化。
3. 写 `parseArchiveName()`：三种正则 + 合法性校验（月 1–12、日 1–31、时 0–23、分秒 0–59），解析失败返回 `null`。
4. 接 `collector.onSnapshot`：仅 `isArchive` 解析，日志一行摘要；失败 `logError('parse', …)`，快照不删。
5. 改 `game-dir.ts` 的 `sample-parse`：按 `mtime` 倒序取前 5 个归档真解析。
6. `env-report.ts` 补解析样本行。
7. `doc/data-format.md` 同步容器事实与 §10 回填。
8. 新增测试与全量四项验证（type-check / lint / test / build）。

验收（对应 epic 五条）：

1. **四段落位**：用 `writeBinary` / `writeKData` / GBK 文本三种方式各造一份含 `GKP_Map` / `GKP_Time` / `GKP_Record` / `GKP_Account` 的样本，三种都能解析出四段，字段落位与 `§8.2` 映射表逐条对应（`szName→itemName`、`nQuality→quality`、`szNpcName→sourceNpc`、`szPlayer→buyer`、`nMoney→price`、`nGold→amount+direction`、`dwMapID→mapId`）。
2. **三种文件名**：`2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat`、`2026-12-07-20-43-37.gkp.jx3dat`、`2026-12-07.gkp.jx3dat` 各一条，`startedAt` 与 `dungeonName` 正确；`2026-13-45-99-99-99_x.gkp.jx3dat` 判为不可解析时间并回落 `GKP_Time`。
3. **正负号**：`nMoney = -500` → `category: 'subsidy'`、`price: 500`；`nGold = -1000` → `direction: 'expense'`、`amount: 1000`。
4. **三条过滤**：`bDelete: true` 的记录不出现；`nGold: 0`（`|nGold| < 1`）不出现；`szPlayer: 'System'` + `nGold: 5` 在默认开关下不出现，`includeSystem: true` 时也不出现（<10），`nGold: 50` 才出现且 `kind: 'system'`。
5. **非法字节不抛**：在 GBK 文本中插入 `0x81 0x30` 这类非法序列，函数返回 `ok: true` 且有 `warnings` 记录解码降级；完全随机的 200 字节返回 `ok: false, reason: 'container' | 'syntax'`，不抛异常。

额外测试：`return` 前缀剥离、空 `GKP_Record`、`GKP_Record` 是对象而非数组、`nMoney` 是字符串 `'3000'`、`nMoney` 是 `''`（降级 `undefined` + warning）。

## Verification

- `npm run type-check`：通过（node + web 两套）
- `npm run lint`：通过
- `npm test`：**80 passed**（61 → 80，新增 `tests/gkp-parse.test.ts` 19 条）
- `npm run build`：通过；`out/main/index.js` 66 KB，外部 require 只有 `@jx3box/jx3-luadata` / `iconv-lite` / `better-sqlite3` / `electron` / node 内置
- 未做的验证：**没有出安装包**。已用 `electron-builder --win --dir` 生成 `release/win-unpacked` 并确认 `app.asar` 内含完整依赖树（`@jx3box/jx3-luadata` / `luadata` / `lzfjs` / `crc` / `lodash` / `iconv-lite` / `safer-buffer`），`dist/index.js` 在包内；另用 `npx electron` 跑了一次冒烟：`unserialize` + GBK 往返 + `isKData/isBinary` 在 Electron 运行时全部正常。复测前出正式安装包时再确认一次体积与启动。

真机复测提示（已可写进 `doc/testing-guide.md` 的 F 项）：`tmp` 里的快照若为容器格式，控制台会出现 `[parse] 归档 … 容器=kdata/binary/text`；设置页「生成检测报告」的第【6】节新增「解析样本」一段，直接写出容器类型与条数。

## Review Triage Log

Pass 1（自审，无 reviewer subagent 可用）：

| # | finding | verdict | route | evidence |
| --- | --- | --- | --- | --- |
| 1 | 库的 `isKData` / `readKData` / `isBinary` / `readBinary` 内部用 `buffer.buffer`，**忽略 byteOffset** | accepted | 改实现 | 探针：把 binary 嵌进大 Buffer 后偏移 4 字节，`isBinary` 返回 false、`readBinary` 读出 `3.03e-152`。实现里统一 `toArrayBuffer()` 复制成独立 ArrayBuffer |
| 2 | `writeKData` 的压缩判断用的是 `options.compress`，默认形参 `compress = Lzf` 不参与判断 | rejected | 记录，不影响产品 | 只有写入端有 bug；真机文件由游戏生成。测试里构造 KData 时显式传 `KDATA_COMPRESS_FLAG.Lzf`，往返已验通 |
| 3 | `luadata.unserialize` 不认 `return` 前缀 | accepted | 改实现 | 探针：`unserialize('return {a=1}')` 抛 `attempt to refer a non-exists global variable`；剥前缀后正常 |
| 4 | `unserialize` 默认返回 `Map`，`JSON.stringify` 看着像 `{}`，容易误判"解析失败" | accepted | 记录 + 用 `dictType: 'object'` | 探针第一轮全部打印 `{}`，实为 Map |
| 5 | binary 读出来的数组是 0 基数字键对象 | accepted | 改实现 | `{0:{…}}`；`mapToJs()` 只在键为连续整数且最小值 0 或 1 时转数组 |
| 6 | "是不是金团表"若按"四段都要有值"判，刚开局的空表会误判失败 | accepted | 改实现 | 改为"存在 `GKP_` 前缀的键即通过"；`{hello:'world'}` 仍判 `not-gkp` |
| 7 | epic 写"`NaN / '' / null` 一律降级并记 warning" | accepted（收敛） | 改实现 + 记录偏差 | 空值视为"字段缺失"不记 warning，只有"有值但转不了数"才记——否则手动记录的每个空 `szNpcName` 都会刷日志 |
| 8 | `sample-parse` 逐份解析 1295 个归档会拖住向导 | accepted | 改实现 | 按 mtime 取最近 5 份，任一成功即通过 |
| 9 | `characterOf` 返回 `UID@客户端/角色`，直接当 `character_name` 会把账号 ID 写进账 | accepted | 改实现 | `characterNameOf()` 取最后一段，`@` 前是纯数字取 `@` 后，否则取 `@` 前（兼容 `一坨稀粑粑@隐归`） |
| 10 | 是否在 S6 就把解析结果落库 | rejected | — | 幂等键、事务、冲突裁决是 S7；混在一起后无法区分"解析错"还是"入库错" |
