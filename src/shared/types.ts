/**
 * 主进程与渲染进程共享的领域类型。
 *
 * 约定：
 * - 这里只放"形状"，不放逻辑；任何解析、计算都在 main 或 renderer 各自的模块里。
 * - 所有来自外部（.jx3dat 文件、数据库）的数据在进入业务前都必须经过一次校验，
 *   因此这里允许字段可选，用 `?` 表达"可能不存在"，而不是用 `any`。
 */

import type { DungeonScale } from './dungeon-scale'

/** 区服 */
export interface Server {
  id: string
  name: string
}

/** 心法（门派内功） */
export interface School {
  id: string
  name: string
  forceId?: number
  forceName?: string
}

/** 游戏目录配置：只支持一个，正式服（旗舰 / 无界），不含怀旧服 */
export interface GameDir {
  id: string
  /** 用户选择的原始目录 */
  root: string
  /** 探测到的 MY#DATA 实际路径 */
  dataDir?: string
  /** 用户命名的标签，如「正式服」 */
  label: string
  /** 最近一次校验是否通过 */
  valid: boolean
  /** 最近一次校验时间 */
  checkedAt?: string
}

/** 角色档案 */
export interface Character {
  id: number
  name: string
  server: string
  /** 心法，如「北傲诀」 */
  school?: string
  /** 心法是否已经用户确认，确认后不再自动推断 */
  schoolConfirmed: boolean
  /** MY#DATA 下的角色目录名，用于与文件绑定 */
  roleDir?: string
  note?: string
  createdAt: string
  updatedAt: string
}

/** 场次状态 */
export type RaidStatus = 'draft' | 'confirmed' | 'excluded'

/** 场次来源 */
export type RaidSource = 'auto' | 'manual'

/** 一场副本 */
export interface Raid {
  id: number
  characterId: number
  dungeonName: string
  difficulty?: string
  startedAt: string
  endedAt?: string
  /** 推断人数，UI 上必须标注为推断值 */
  playerCount?: number
  playerCountConfirmed: boolean
  includeInStats: boolean
  status: RaidStatus
  source: RaidSource
  sourceFile?: string
  contentHash?: string
  incomeTotal: number
  expenseTotal: number
  netTotal: number
  note?: string
  createdAt: string
  updatedAt: string
}

/** 掉落/拍卖明细的一条 */
export interface RaidLoot {
  id: number
  raidId: number
  recordKey?: string
  itemName?: string
  /** 品质 1..5 */
  quality?: number
  /** 掉落来源 BOSS */
  sourceNpc?: string
  /** 买家 */
  buyer?: string
  price: number
  category: 'loot' | 'subsidy' | 'manual'
  /** 0 表示非物品的手动记录 */
  nUiId?: number
  occurredAt?: string
}

/** 收支方向 */
export type AccountDirection = 'income' | 'expense'

/** 收支类型 */
export type AccountKind = 'salary' | 'subsidy' | 'trade' | 'system' | 'manual'

/** 收支明细的一条 */
export interface RaidAccount {
  id: number
  raidId: number
  recordKey?: string
  characterName: string
  /** 交易对方，'System' 表示系统收支 */
  counterparty?: string
  direction: AccountDirection
  amount: number
  kind: AccountKind
  mapId?: number
  occurredAt?: string
}

/** 导入日志 */
export interface ImportLog {
  id: number
  filePath: string
  contentHash: string
  importKey: string
  parsedAt: string
  status: 'success' | 'parse_error' | 'skipped' | 'duplicate'
  errorMessage?: string
  rawCopyPath?: string
}

/** 应用运行状态：采集层是否在工作 */
export type CollectorState = 'unconfigured' | 'idle' | 'watching' | 'raid_active'

/**
 * 落盘的配置。只有用户显式给出的东西才写在这里：
 * 路径、标签、开关。任何推测出来的值都不进来（见 AGENTS.md 硬约束 0）。
 * 单目录：只支持正式服（旗舰 / 无界），不含怀旧服。
 */
export interface AppConfig {
  /** 配置结构版本，将来加字段时按它做兼容 */
  version: number
  /** 唯一的游戏目录；未配置为 null */
  gameDir: GameDir | null
  /** 界面相关的用户设置；缺失时用默认值，不影响老配置 */
  ui?: UiConfig
}

/**
 * 悬浮球位置与开关（E05-S3）。
 *
 * `x` / `y` 是 DIP（Electron 的窗口坐标单位），不是物理像素——
 * 存物理像素在 150% 缩放下会漂。未设置过就是 undefined，由主进程算默认位置。
 */
export interface FloatBallConfig {
  enabled: boolean
  x?: number
  y?: number
}

export interface UiConfig {
  floatBall?: FloatBallConfig
}

/** 渲染层看到的悬浮球状态 */
export interface FloatBallState {
  enabled: boolean
  x: number
  y: number
}

/** 当前登录角色（主窗口侧栏、悬浮球、托盘共用） */
export interface CurrentRoleInfo {
  guid: string
  name: string
  server: string
  /** 心法名；没有在场数据时为 null */
  school: string | null
  /** 仅识别到门派、尚未定具体心法时的门派名（如「明教」），用于预填门派图标 */
  schoolHint: string | null
  /** 是否在副本内 */
  inDungeon: boolean
  dungeonIds: number[]
  /** game-session = SG#data/日志证据；presence = dungeon_stat 兜底 */
  source: 'game-session' | 'presence'
  observedAt: string
}

/** 采集层需要的配置摘要，由主进程算好交给渲染层，渲染层不自己判"算不算已配置" */
export interface ConfigSummary {
  configured: boolean
  gameDir: GameDir | null
  collectorState: CollectorState
  /**
   * 配置在、但目录已经找不到了（改名 / 拔盘 / 重装）。
   * 只意味"这个目录不可用"，不影响历史账本的查看与导出。
   */
  missing: boolean
}

/** 保存目录的结果：渲染层只看这两个字段，不需要知道错误码之外的东西 */
export type SaveGameDirResult =
  | { ok: true; summary: ConfigSummary }
  | { ok: false; error: SaveGameDirError }

export type SaveGameDirError =
  | 'INVALID_ARGUMENT'
  | 'NOT_ABSOLUTE_PATH'
  | 'VALIDATION_FAILED'
  | 'WRITE_FAILED'

/** 校验项级别：硬性失败不许保存，软性失败只标"待诊断" */
export type CheckLevel = 'hard' | 'soft'

/** 五项校验的稳定 id，UI 与测试都按它断言，不依赖顺序 */
export type GameDirCheckId =
  | 'readable'
  | 'my-data'
  | 'character-data'
  | 'sample-parse'
  | 'tree-writable'

/** 一条校验结论 */
export interface GameDirCheck {
  id: GameDirCheckId
  level: CheckLevel
  /** 给人看的一句话标题，UI 不自己拼 */
  label: string
  passed: boolean
  /** 未通过时的原因；通过时留空 */
  message?: string
}

/** 一次目录检查的完整结论，定位结果与五项校验都在里面 */
export interface GameDirInspection {
  /** 定位到的 MY#DATA；没定位到为 null */
  dataDir: string | null
  /** MY#DATA 下的角色目录数 */
  characterCount: number
  /** 各角色 userdata/gkp 下的 .jx3dat 文件数 */
  recordCount: number
  checks: GameDirCheck[]
  /** 硬性项全过才允许保存 */
  canSave: boolean
  /** 展示用结论：成功时是"已定位到 …"，失败时是第一处失败原因 */
  message: string
}

/**
 * 数据库状态：
 * - ready    已配置，正常打开并跑过迁移，可写
 * - readonly 未配置但历史库已存在，只读打开，历史账本仍可看
 * - absent   未配置且没有库文件，刻意不创建
 * - error    库存在但打不开，原因带给界面
 */
export type DatabaseState = 'ready' | 'readonly' | 'absent' | 'error'

export interface DatabaseStatus {
  state: DatabaseState
  error: string | null
}

/** 环境检测报告的结果：成功时带落盘路径与全文，失败只带一句话原因 */
export type EnvReportResult =
  | { ok: true; path: string; text: string; summary: string; durationMs: number }
  | { ok: false; error: string }

/** 渲染层上报一条错误给主进程落盘 */
export interface ErrorReportInput {
  /** 出错位置，如 'vue' / 'window' / 'promise' / 'settings:save' */
  scope: string
  message: string
  stack?: string
  extra?: Record<string, unknown>
}

/** 一个错误日志文件 */
export interface ErrorLogFile {
  name: string
  path: string
  size: number
  mtimeMs: number
}

/** 日志目录与最近文件，设置页用 */
export interface ErrorLogInfo {
  dir: string | null
  files: ErrorLogFile[]
}

/** 应用信息，供设置页与关于页展示 */
export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: NodeJS.Platform
  arch: string
  /** 应用数据目录（数据库、备份、日志所在） */
  userDataPath: string
  /** 本地数据库是否可用 */
  database: DatabaseStatus
}

/** 账本列表的一行：raids 与 characters 已 join 好，渲染层不自己拼 */
export interface LedgerRowData {
  id: number
  character: string
  server: string
  /** 心法（characters.school）；门派由渲染层用 xinfa 反查 */
  xinfa: string
  dungeon: string
  difficulty: string
  /** 推断人数（明细里出现过的角色去重） */
  playerCount: number
  /** 副本规格：25 人本 / 10 人本 / 其他 / 未知，由副本名判定 */
  scale: DungeonScale
  income: number
  expense: number
  net: number
  /** ISO 8601 带本地偏移 */
  startedAt: string
  /** ISO 8601 带本地偏移；聊天补账的场次才有结束时刻，手记的可能为空串 */
  endedAt: string
  /** 整场口径备注（拍团总收入 / 补贴 / 可用 / 人数），列表上直接展示 */
  note: string
  /** 收入构成：底薪 / 补贴（都属于收入侧，用来在明细列拆开看） */
  salary: number
  subsidy: number
  /** 支出构成：竞拍成交 */
  trade: number
  status: RaidStatus
  source: RaidSource
  /** `raids.include_in_stats`：这一场是否计入统计 */
  includeInStats: boolean
}

/** 可排序的列，白名单之外的一律按默认排序 */
export type RaidSortField =
  | 'startedAt'
  | 'endedAt'
  | 'character'
  | 'dungeon'
  | 'income'
  | 'expense'
  | 'net'

/** 账本查询条件：全部交给主进程，渲染层只负责收集 */
export interface RaidFilter {
  /** 角色 / 副本 / 区服 的模糊匹配 */
  keyword?: string
  /** 角色名精确匹配 */
  character?: string
  /** 副本名精确匹配 */
  dungeon?: string
  source?: RaidSource
  /** 是否计入统计；不传表示不限 */
  stats?: 'included' | 'excluded'
  /** 开始时间下界（ISO） */
  from?: string
  /** 开始时间上界（ISO） */
  to?: string
  sortBy?: RaidSortField
  sortOrder?: 'asc' | 'desc'
  /** 从 1 开始 */
  page?: number
  pageSize?: number
}

/** 当前筛选条件下的全量聚合，与分页无关 */
export interface RaidAggregates {
  count: number
  incomeTotal: number
  expenseTotal: number
  netTotal: number
}

/** 一页账本数据 + 筛选结果的全量聚合 + 筛选项候选值 */
export interface RaidPage {
  rows: LedgerRowData[]
  /** 满足筛选条件的总条数 */
  total: number
  page: number
  pageSize: number
  aggregates: RaidAggregates
  /** 下拉框候选：库里出现过的角色与副本，不受当前筛选影响 */
  facets: {
    characters: string[]
    dungeons: string[]
  }
}

/** 账本汇总：只算未排除的场次，System 收支不进这两项 */
export interface LedgerSummary {
  raidCount: number
  incomeTotal: number
  expenseTotal: number
  netTotal: number
}

/**
 * 开机自启状态。
 *
 * 一律从 `app.getLoginItemSettings()` 现读：注册表被清理、用户手动删掉启动项，
 * 本地标志位都会变成谎言。
 */
export interface LaunchSettings {
  /** 开发模式下 execPath 是 electron.exe，注册进去等于开机启动一个空 Electron */
  supported: boolean
  openAtLogin: boolean
  /** 不支持或读写失败的原因，直接显示在开关下方 */
  reason?: string
}

/** 聊天记录流水线诊断：回答「为什么这一场没记上」的只读计数 */
export interface ChatlogDiagnostics {
  running: boolean
  polls: number
  filesRead: number
  rowsRead: number
  signals: number
  watchWakes: number
  unstable: number
  applied: number
  skippedByReason: Record<string, number>
  lastSignalAt: string | null
  lastError: string | null
  lastErrorAt: string | null
}

/** 场次详情里的一条收支 */
export interface RaidDetailAccountRow {
  id: number
  direction: AccountDirection
  kind: string
  amount: number
  occurredAt: string | null
}

/** 场次详情里的一条聊天来源原文 */
export interface RaidDetailSource {
  id: number
  kind: 'settle' | 'income' | 'purchase' | 'dungeon'
  occurredAt: string | null
  text: string
}

/** 场次详情页数据：标题 + 三指标 + 收支明细 + 聊天来源时间线 */
export interface RaidDetailData {
  id: number
  character: string
  server: string
  xinfa: string
  dungeon: string
  difficulty: string
  /** 推断人数（明细里出现过的角色去重） */
  playerCount: number
  income: number
  expense: number
  net: number
  startedAt: string
  endedAt: string
  note: string
  status: RaidStatus
  source: RaidSource
  includeInStats: boolean
  accounts: RaidDetailAccountRow[]
  sources: RaidDetailSource[]
}

/**
 * 场次的明细行：掉落与收支合成一条时间线，供拆分对话框勾选
 */
export interface RaidDetailRow {
  /** 来自哪张表，拆分时按它回写 */
  kind: 'loot' | 'account'
  id: number
  /** 主文案：物品名 / 收支类型 */
  label: string
  /** 副文案：买家 / 交易对方 */
  detail: string
  amount: number
  /** 收支方向；掉落行为 null（价格是拍出价，不是本人的收入或支出） */
  direction: AccountDirection | null
  occurredAt: string | null
}

/** 一场里本角色买下的一件东西：只保留「多少钱买了什么」 */
export interface RaidExpenseItem {
  /** 装备名；对不上具体物品时是兜底文案 */
  label: string
  amount: number
}

/**
 * 一场的支出明细。
 *
 * `total` 取自 `raids.expense_total`（由收支账算出），`items` 取自买家是本角色的掉落。
 * 两者对不上时由主进程补一条差额行，保证「明细合计 = 行上的支出」始终成立。
 */
export interface RaidExpenses {
  items: RaidExpenseItem[]
  total: number
}

/** 一次改账（合并 / 拆分）的结果：失败时 reason 直接给用户看 */
export type EditResult =
  | { ok: true; logId: number; raidId: number }
  | { ok: false; reason: string }

/** 人工记一笔的表单内容；金额单位金，主进程再校验一遍 */
export interface ManualRaidInput {
  characterName: string
  /** 留空按「未知」存，和自动导入取不到区服时一致 */
  server: string
  /** 心法；空串表示没填 */
  school: string
  dungeonName: string
  /** 渲染层已合成好的 ISO 时刻（日期 + 可选时间，没填算当天 00:00） */
  startedAt: string
  income: number
  expense: number
  note: string
}

/**
 * 人工新建的结果。
 * 不复用 `EditResult`：那个带 `logId`，而新建一笔没有可撤销的改账快照，硬塞一个 0 会骗人。
 */
export type ManualRaidResult = { ok: true; raidId: number } | { ok: false; reason: string }

/** 删除账目 / 删除角色的结果；deletedRaids 仅删除角色时返回连带删除的场次数 */
export interface DeleteResult {
  ok: boolean
  reason?: string
  deletedRaids?: number
}

/** 操作记录一条，用于「最近操作」列表与撤销 */
export interface EditLogEntry {
  id: number
  op: 'merge' | 'split' | 'adjust' | 'unknown'
  /** 给人看的一句话，主进程拼好，渲染层不自己拼 */
  summary: string
  createdAt: string
  /** 已被撤销过就不能再撤（撤销本身也写一条记录） */
  undone: boolean
}

/** 角色页的一行：档案 + 他在账本里的成绩 */
export interface CharacterRow {
  id: number
  name: string
  server: string
  /** 心法；未识别为空串 */
  school: string
  /** 仅识别到门派时的门派名；用于预填门派图标 */
  schoolHint: string
  /** 心法是否用户确认过 */
  schoolConfirmed: boolean
  /** MY#DATA 下的角色目录，用来和文件绑定 */
  roleDir: string
  /** 背包现有金币（单位：金） */
  gold: number
  /** 是否计入角色页的背包金币合计 */
  goldIncluded: boolean
  /** 金币最近更新时间（ISO）；从未记录为 null */
  goldUpdatedAt: string | null
  raidCount: number
  incomeTotal: number
  expenseTotal: number
  netTotal: number
  /** 最近一场的开始时间；一场都没有时为 null */
  lastRaidAt: string | null
  /** 最近一场的副本名 */
  lastDungeon: string
}


/** 写心法的结果；失败时 `reason` 直接给界面显示 */
/** 角色心法自动识别结果 */
export interface CharacterSchoolResult {
  ok: boolean
  reason?: 'not-found' | 'unknown-school'
}

/** 新自动识别入账一条账本后，主进程推给渲染层的提示数据 */
export interface AutoRecordedPayload {
  raidId: number
  characterName: string
  dungeonName: string
  recordedAt: string
}

/** 角色背包金币更新结果 */
export interface CharacterGoldResult {
  ok: boolean
  reason?: 'not-found' | 'invalid-gold'
}

/** 统计里的一个分组（按副本 / 按角色 / 按月） */
export interface StatBucket {
  /** 分组名：副本名 / 角色名 / `2026-12` */
  label: string
  raidCount: number
  incomeTotal: number
  expenseTotal: number
  netTotal: number
}

/**
 * 统计页的数据。
 *
 * 口径与账本列表一致：只算 `include_in_stats = 1` 且未被排除的场次。
 * 5 人本、手动标成「不计入」的场次都不进这里——两处数字对不上时，
 * 问题一定出在「这一场到底算不算」，而不是统计公式。
 */
export interface StatisticsData {
  overview: {
    raidCount: number
    incomeTotal: number
    expenseTotal: number
    netTotal: number
    /** 平均每场净收益；0 场时为 0 */
    avgNet: number
    firstAt: string | null
    lastAt: string | null
  }
  byDungeon: StatBucket[]
  byCharacter: StatBucket[]
  byMonth: StatBucket[]
  /**
   * 月 × 角色，一行一个组合（`label` 是 `2026-12`，`character` 是角色名）。
   *
   * 折线要能按角色切换，又不想为每次切换再发一次 IPC——月份数 × 角色数
   * 撑死几十行，一次取回来在前端挑就够了。
   */
  byMonthByCharacter: Array<StatBucket & { character: string }>
}

/** 导出格式：CSV（带 BOM）/ Excel / 图片（当前列表的表头 + 明细 + 合计） */
export type ExportFormat = 'csv' | 'xlsx' | 'png'

/**
 * 导出请求：范围 = 当前筛选与当前排序。
 *
 * 不带分页字段——分页只影响屏幕上显示几行，导出永远是「这个筛选下的全部」。
 */
export interface ExportRequest {
  filter: Omit<RaidFilter, 'page' | 'pageSize'>
  format: ExportFormat
}

export interface ExportResult {
  ok: boolean
  /** 写成功时的绝对路径；取消时不返回 */
  path?: string
  /** 用户在保存框里点了取消 */
  cancelled?: boolean
  /** 成功导出的行数，用来在界面回显「导了 N 条」 */
  rowCount?: number
  error?: string
}
