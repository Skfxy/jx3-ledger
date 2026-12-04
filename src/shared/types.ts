/**
 * 主进程与渲染进程共享的领域类型。
 *
 * 约定：
 * - 这里只放"形状"，不放逻辑；任何解析、计算都在 main 或 renderer 各自的模块里。
 * - 所有来自外部（.jx3dat 文件、数据库）的数据在进入业务前都必须经过一次校验，
 *   因此这里允许字段可选，用 `?` 表达"可能不存在"，而不是用 `any`。
 */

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

/** 游戏目录配置：一个用户可以配多个（正式服 / 怀旧服 / 不同客户端） */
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

/** 数据库可用状态，初始化失败时把原因带给界面 */
export interface DatabaseStatus {
  ready: boolean
  error: string | null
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
