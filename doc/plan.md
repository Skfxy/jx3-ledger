# 剑网三副本账本工具 - 开发计划

> 版本：v3.0
> 更新日期：2026-12-04
> 状态：待开发（M0 探针未执行）

---

## 1. 项目定位与边界

**一句话**：让金团玩家打完副本就顺手多出一笔准确的账，不用再对着金团面板手抄。

**做什么**
- 跟着游戏进程自动启动，跟着角色自动切换账本
- 自动识别"这是一场 10 人以上的 PVE 副本"
- 自动从茗伊金团记录里读出掉落、成交价、本角色工资与花费
- 允许手动修正、手动追加

**不做什么（写死在文档里，防止后期膨胀）**

| 不做 | 原因 |
|---|---|
| 联网、云同步、账号体系 | 纯本地工具，这是它相对网页版的核心差异 |
| 读游戏内存 / 注入 / hook | 触碰反作弊红线 |
| 写入游戏目录 | 一旦写坏插件数据，用户所有历史记录全丢 |
| 自动操作游戏内界面 | 不做自动化脚本 |
| 脚本/宏/一键打本 | 与"记账"无关 |

**参考产品**：剑网三 TNT 工作台（jx3box 工具 109464）、剑网三长安记银（已下线）。只参考信息组织方式，不参考技术实现。

---

## 2. 技术选型

| 类别 | 选择 | 理由 |
|---|---|---|
| 桌面框架 | Electron 31 | 前端栈直接复用；chokidar、better-sqlite3 生态成熟 |
| 前端 | **Vue 3.5 + TypeScript** | 用户主栈；`<script setup>` 让账本这类表单密集页面更短 |
| UI | **Element Plus 2.8** | 中文桌面端组件最全；与既有 `vue-temp` 脚手架一致，可直接复用配置 |
| 状态 | Pinia | Vue 官方推荐，devtools 好用 |
| 路由 | vue-router 4 | |
| 数据库 | SQLite + better-sqlite3 | 本地、单文件、支持复杂聚合 |
| 图表 | ECharts 5 + vue-echarts | 中文友好、离线可用 |
| 构建 | electron-vite + @vitejs/plugin-vue | 主/渲染双进程 HMR |
| 文件监听 | chokidar 3 | `awaitWriteFinish` 是刚需 |
| 编码 | iconv-lite | GBK → UTF-8 |
| Lua 解析 | luadata | 轻量解析 `.jx3dat` |
| 打包 | electron-builder | NSIS 安装包 + 便携版 |

**脚手架基线**：`C:\Users\xnyf\Desktop\vue-temp`（Vue 3.5 + Element Plus + Pinia + vue-router + Vite 5 + TS + vitest + unplugin-vue-components/icons）。迁移时只搬 Renderer 侧配置，主进程按 electron-vite 约定重建；注意其 `"type": "module"` 与主进程 CJS 输出的冲突。

**被否掉的方案**
- 自动探测游戏路径（注册表 / 快捷方式 / 扫盘）：开发机无游戏，无法验证；用户安装形态过于多样，猜错的代价是静默失效。改为用户显式指定 + 校验，见 FR-00
- Tauri：体积小但 Rust 侧文件监听/原生模块要给本项目增加一门语言，不值
- 纯 Web + 本地服务：启动要多开一个进程，用户无感但部署更麻烦
- 直接读游戏内存拿团队人数：越界

---

## 3. 项目结构

见 `AGENTS.md`。核心分层：

```
main（Node）  → 只做 IO：文件、DB、进程、监听
preload       → 白名单桥
renderer（Vue）→ 只做展示
shared        → 类型与常量，两端共用
```

---

## 4. 数据库设计

设计原则：**以"场次"为中心**，而不是以"流水"为中心。

理由：需求 3.2 要求的是一条记录里同时含收入与支出——`柳风骨 / 霸刀 / 决战天策府 / 收入 2000 / 花费 1000 / 2026-12-04`。若拆成 income/expense 两张流水表，这条记录永远拼不回来，也无法回答"这场我赚了多少"。所以一场副本 = `raids` 一行 + 明细若干行，聚合值冗余存在 `raids` 上供列表直读。

### 4.1 角色表 `characters`

```sql
CREATE TABLE characters (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,                 -- 角色名
  server            TEXT NOT NULL,                 -- 区服
  school            TEXT,                          -- 心法，如 北傲诀
  school_confirmed  INTEGER NOT NULL DEFAULT 0,    -- 是否经用户确认（1=不用再推断）
  role_dir          TEXT,                          -- MY#DATA 下的角色目录名，用于自动绑定
  note              TEXT,
  created_at        DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(name, server)
);
```

### 4.2 场次表 `raids`

```sql
CREATE TABLE raids (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id            INTEGER NOT NULL,
  dungeon_name            TEXT NOT NULL,
  difficulty              TEXT,                    -- 普通/英雄/挑战，识别不到留空
  started_at              DATETIME NOT NULL,
  ended_at                DATETIME,
  player_count            INTEGER,                 -- 推断值
  player_count_confirmed  INTEGER NOT NULL DEFAULT 0,
  include_in_stats        INTEGER NOT NULL DEFAULT 1,  -- 0=不参与统计（如人数不足被排除）
  status                  TEXT NOT NULL DEFAULT 'draft', -- draft|confirmed|excluded
  source                  TEXT NOT NULL DEFAULT 'auto',  -- auto|manual
  source_file             TEXT,
  content_hash            TEXT,
  income_total            REAL NOT NULL DEFAULT 0,
  expense_total           REAL NOT NULL DEFAULT 0,
  net_total               REAL NOT NULL DEFAULT 0,
  note                    TEXT,
  created_at              DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at              DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (character_id) REFERENCES characters(id)
);

CREATE INDEX idx_raids_char_time ON raids(character_id, started_at DESC);
CREATE UNIQUE INDEX idx_raids_source ON raids(content_hash) WHERE content_hash IS NOT NULL;
```

### 4.3 掉落/拍卖明细 `raid_loot`

```sql
CREATE TABLE raid_loot (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  raid_id     INTEGER NOT NULL,
  record_key  TEXT,                    -- 茗伊 key，去重用
  item_name   TEXT,
  quality     INTEGER,                 -- 1..5，用于配色与稀有标记
  source_npc  TEXT,                    -- 掉落来源 BOSS
  buyer       TEXT,                    -- 买家角色名
  price       REAL NOT NULL DEFAULT 0,
  category    TEXT NOT NULL DEFAULT 'loot', -- loot|subsidy|manual
  n_ui_id     INTEGER,                 -- 0 表示非物品的手动记录
  occurred_at DATETIME,
  FOREIGN KEY (raid_id) REFERENCES raids(id) ON DELETE CASCADE
);

CREATE INDEX idx_loot_raid ON raid_loot(raid_id);
```

### 4.4 收支明细 `raid_accounts`

```sql
CREATE TABLE raid_accounts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  raid_id        INTEGER NOT NULL,
  record_key     TEXT,
  character_name TEXT NOT NULL,               -- 记录主体（本角色或团队成员）
  counterparty   TEXT,                        -- 交易对方，'System' 表示系统
  direction      TEXT NOT NULL,               -- income|expense
  amount         REAL NOT NULL CHECK (amount >= 0),
  kind           TEXT NOT NULL DEFAULT 'trade', -- salary|subsidy|trade|system|manual
  map_id         INTEGER,                     -- 金钱变动时地图，辅助判定归属
  occurred_at    DATETIME,
  FOREIGN KEY (raid_id) REFERENCES raids(id) ON DELETE CASCADE
);

CREATE INDEX idx_accounts_raid ON raid_accounts(raid_id);
```

### 4.5 导入日志 `import_logs`

```sql
CREATE TABLE import_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  file_path     TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  import_key    TEXT NOT NULL,
  parsed_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
  status        TEXT NOT NULL,              -- success|parse_error|skipped|duplicate
  error_message TEXT,
  raw_copy_path TEXT                        -- 留档副本位置
);

CREATE UNIQUE INDEX idx_import_key ON import_logs(import_key);
CREATE INDEX idx_import_hash ON import_logs(content_hash);
```

### 4.6 修改留痕 `edit_logs`

```sql
CREATE TABLE edit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  target_table TEXT NOT NULL,
  target_id   INTEGER NOT NULL,
  action      TEXT NOT NULL,             -- update|delete|insert
  before_json TEXT,
  after_json  TEXT,
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

手动修正（3.3）与手动追加（3.4）都写这张表，保证"能改"也"能查、能撤"。

### 4.7 需求 3.2 那条记录的取数

```sql
SELECT c.name, c.school, r.dungeon_name, r.income_total, r.expense_total, r.started_at
FROM raids r JOIN characters c ON c.id = r.character_id
WHERE r.status = 'confirmed'
ORDER BY r.started_at DESC;
```

---

## 5. 功能模块与需求映射

| 编号 | 需求 | 实现要点 | 优先级 |
|---|---|---|---|
| FR-00 | **用户手动指定游戏目录** | 首次启动强制配置向导 + 目录校验（上下 2 层定位 `MY#DATA`）+ 多客户端目录列表 + 失效复检。**不做自动探测** | P0（前置） |
| FR-01 | 游戏启动时自动启动工具 | `app.setLoginItemSettings` 开机自启 + 进程轮询（5s）检测 `JX3.exe`，检测到则唤起窗口/托盘 | P1 |
| FR-02 | 选择区服/角色后登录成功，捕获角色名与心法 | 从 `MY#DATA` 目录变化推断当前活跃角色；心法走三级推断链 + 记忆 | P0 |
| FR-03 | 10 人以上副本才开始记账 | 人数推断（去重玩家数）+ 阈值可配（默认 10）+ 手动确认 | P0 |
| FR-03-1 | 动态捕获副本掉落（BOSS、装备名） | 直接读 `GKP_Record` 的 `szNpcName` / `szName` / `nQuality`，实时监听 `current.gkp` | P0 |
| FR-03-2 | 结算时捕获本角色花费与获得 | 监听归档文件出现 → 解析 `GKP_Account` → 生成场次账本 | P0 |
| FR-03-3 | 支持手动修正账本 | 场次详情页可改金额/副本名/日期/心法，写 `edit_logs` | P0 |
| FR-03-4 | 支持手动追加账本 | 手动新建场次，角色可从已有列表选或新填，只填收入/支出 | P0 |
| FR-04 | 账本列表与筛选（按月/角色/副本） | Vue 表格 + 聚合查询 | P1 |
| FR-05 | 统计图表 | 月度净收益趋势、副本收益排行、角色收益对比 | P2 |
| FR-06 | 导出 CSV / Excel / 图片 | `xlsx` + `html2canvas` | P2 |
| FR-07 | 桌面悬浮球 | 常驻置顶、可拖动、记忆位置、点击唤出主界面 | P2 |
| FR-08 | 设置页 | 游戏目录、人数阈值、系统收支开关、自启开关、数据目录 | P1 |

完整验收标准见 `requirements.md`。

---

## 6. 数据采集方案（摘要）

完整设计见 `architecture.md`，这里只列决定性的五条：

0. **前置**：游戏目录由用户指定并通过校验，否则采集层不启动（见 FR-00）
1. **触发**：监听 `MY#DATA/**/userdata/gkp/`，`awaitWriteFinish` 防半写
2. **快照**：先复制到 `%APPDATA%/jx3-ledger/tmp/` 再解析，绝不直接读游戏文件
3. **解析**：GBK 解码 + Lua table 解析 + 字段别名容错
4. **入库**：`import_key = sha1(path|GKP_Time|record.key)` 保证幂等

**结算信号的选择**：不用聊天记录里的"工资已发放"，而是用"归档文件出现"。前者依赖频道可见性与文本格式，后者是插件确定性行为。

---

## 7. 游戏联动

### 7.1 进程检测

```typescript
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export async function isGameRunning(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('tasklist', [
      '/FI', 'IMAGENAME eq JX3.exe', '/NH'
    ], { windowsHide: true })
    return stdout.includes('JX3.exe')
  } catch {
    return false
  }
}
```

- 用 `execFile` 而非 `execSync`：不阻塞主进程事件循环
- 轮询间隔 5s，进入副本靠文件变化而非进程变化判断

### 7.2 开机自启

```typescript
app.setLoginItemSettings({
  openAtLogin: true,
  path: process.execPath,
  args: ['--hidden']   // 启动后静默进托盘，不弹窗打扰
})
```

用户可在设置页关闭，状态用 `app.getLoginItemSettings()` 回读，不自己存标志位。

### 7.3 悬浮球（修正旧文档的错误实现）

旧文档里的示例有三个问题：`getFocusedWindow()` 可能返回 null、`ipcMain.handle` 里 `return Menu.popup()` 返回值无意义、HTML 里多了一个闭合 `</div>`。正确做法：

```typescript
// src/main/window.ts
export function createFloatingWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 56,
    height: 56,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.setAlwaysOnTop(true, 'screen-saver')   // 盖住全屏游戏
  win.setVisibleOnAllWorkspaces(true)
  win.loadFile(join(__dirname, '../renderer/floating.html'))

  // 记忆位置
  const saved = readConfig().floatingPosition
  if (saved) win.setPosition(saved[0], saved[1])

  let saveTimer: NodeJS.Timeout
  win.on('move', () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      const [x, y] = win.getPosition()
      writeConfig({ ...readConfig(), floatingPosition: [x, y] })
    }, 500)   // 拖动结束再落盘，避免高频写
  })

  return win
}
```

要点：
- `setAlwaysOnTop(true, 'screen-saver')` 才能真正压在无边框全屏游戏之上
- 窗口整体设 `focusable: false`，点击不抢游戏焦点（这是悬浮球在游戏里可用的前提）
- 主窗口用 `mainWindow.isVisible() ? hide() : show()`，且判空
- 右键菜单用 `Menu.buildFromTemplate(...).popup({ window: floatingWin })`，由主进程发起，不要在 `handle` 里返回

### 7.4 托盘

常驻托盘图标：显示今日收益、快速打开账本、退出。关闭主窗口默认最小化到托盘，退出走菜单显式操作。

---

## 8. 开发阶段

| 阶段 | 内容 | 工期 | 交付物 |
|---|---|---|---|
| **M0** | **目录配置与校验**：配置向导、`MY#DATA` 定位器、五项校验、多目录管理、失效复检。开发机无游戏，因此校验器必须靠**伪造目录树 + 真实样本文件**做单测，同时把「环境检测」面板一起做出来，用于在用户机器上验证 | 2 天 | 向导可用 + 校验器单测 + 环境检测报告 |
| M1 | 采集管线：监听、快照、解码、解析、归一化、幂等入库 | 3 天 | 解析器单测 + 能跑通一次真实归档 |
| M2 | 账本核心：场次归并、角色档案、手动修正、手动追加、留痕 | 3 天 | 数据库层完整 |
| M3 | Vue 3 界面：账本列表、场次详情、角色、设置 | 4 天 | 可用版本 |
| M4 | 游戏联动：进程检测、开机自启、托盘、悬浮球 | 2 天 | |
| M5 | 统计图表、导出、打包发布 | 2–3 天 | 安装包 |

**合计 16–17 天**。

**M0 为什么必须第一个做**：开发机没有安装游戏，我无法验证任何路径假设。而路径是整条管线的入口——路径错了，监听、解析、入库全部空转。所以 M0 的输出不是一个"探测脚本"，而是**产品内置的目录配置能力** + 一套能在假目录上跑通的校验器。这样即使开发阶段拿不到真实环境，用户第一次启动时也能自己完成配置，并把诊断结果反馈回来。

---

## 9. 依赖清单

### 9.1 运行时

```json
{
  "vue": "^3.5.11",
  "vue-router": "^4.4.5",
  "pinia": "^2.2.4",
  "element-plus": "^2.8.4",
  "@element-plus/icons-vue": "^2.3.1",
  "echarts": "^5.5.0",
  "vue-echarts": "^7.0.0",
  "better-sqlite3": "^11.0.0",
  "chokidar": "^3.6.0",
  "iconv-lite": "^0.6.3",
  "luadata": "latest",
  "dayjs": "^1.11.13",
  "xlsx": "^0.18.5",
  "file-saver": "^2.0.5",
  "html2canvas": "^1.4.1"
}
```

### 9.2 开发

```json
{
  "electron": "^31.0.0",
  "electron-vite": "^2.3.0",
  "electron-builder": "^24.13.0",
  "@vitejs/plugin-vue": "^5.1.4",
  "vite": "^5.4.8",
  "typescript": "~5.4.5",
  "vue-tsc": "^2.1.6",
  "vitest": "^3.2.4",
  "@vue/test-utils": "^2.4.6",
  "eslint": "^8.57.1",
  "prettier": "^3.3.3",
  "unplugin-vue-components": "^0.27.4",
  "unplugin-icons": "^22.1.0"
}
```

---

## 10. 风险清单

| 风险 | 影响 | 对策 |
|---|---|---|
| **游戏目录不可自动探测** | 配错即全部功能失效 | **不探测，改为用户显式指定 + 五项校验**；上下 2 层容错自动纠正；多目录支持多客户端 |
| 用户不知道"游戏目录"该选哪一层 | 首次配置卡住 | 校验器自动纠正层级并回显"已定位到 …"；向导配图示 |
| 游戏目录被移动/改名/移动硬盘拔出 | 采集静默中断 | 启动静默复检 + 托盘与横幅提示；不影响历史数据查看 |
| `current.gkp` 写入频率高，读到半写文件 | 解析失败、脏数据 | 快照 + `awaitWriteFinish` + 体积异常重试 |
| 茗伊升级改字段 | 某天突然不记账 | 字段别名层 + 原始文件留档 + 解析失败降级为待确认 |
| 心法无法 100% 识别 | 账本展示缺字段 | 三级推断 + 一次确认 + 角色档案记忆；允许手动改 |
| 人数只能推断 | 10 人门槛误判 | UI 明示"约 N 人"，一键确认/覆盖，阈值可配 |
| `better-sqlite3` ABI 不匹配 | 安装后启动崩溃 | 构建脚本内置 `electron-rebuild`，CI 与本地同版本 |
| 全屏游戏遮挡悬浮球 | 悬浮球无用 | `screen-saver` 层级 + `focusable: false` |
| 范围膨胀（要打本脚本、要云同步） | 项目失焦 | 第 1 节"不做什么"作为硬边界 |

---

## 11. 参考资源

- 茗伊插件仓库：https://github.com/cattenblue/MY
- 金团数据源：https://github.com/cattenblue/MY/blob/master/MY_GKP/src/MY_GKP_DS.lua
- 金团主实例：https://github.com/cattenblue/MY/blob/master/MY_GKP/src/MY_GKP_MI.lua
- `.jx3dat` 解析库：https://www.jx3box.com/tool/74589
- 参考产品：https://www.jx3box.com/tool/109464 （TNT 工作台）
- JX3DungeonTracker：https://github.com/DUr6Scb2h/JX3DungeonTracker
- 剑网三 icon 图标库：https://www.jx3box.com/app/design/icon （界面图标来源；须在开发期下载后本地打包，运行时不联网，见 INV-2）
