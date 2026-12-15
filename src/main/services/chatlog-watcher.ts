import { mkdirSync } from 'node:fs'
import {
  isRaidStart,
  isSettleSignal,
  parseAuctionStart,
  parseMoneyGain,
  parseDungeonFromAllocation,
  parseDungeonFromVault,
  parseDungeonFromTreasure,
  parseSelfPurchase,
  parseSettlement,
  parseSubsidy,
  parseTrade
} from '@main/services/chatlog-parse'
import type {
  AuctionStart,
  DungeonRef,
  SelfPurchase,
  Settlement,
  Subsidy,
  Trade
} from '@main/services/chatlog-parse'
import { SelfIdentity } from '@main/services/chatlog-identity'
import type { SelfName } from '@main/services/chatlog-identity'
import { characterKeyOf, dbMtime, listChatDbs, readChatMaxTime, readChatRowsSince } from '@main/services/chatlog-reader'
import type { ChatRow } from '@main/services/chatlog-reader'

/**
 * 聊天记录监听。
 *
 * 为什么是轮询而不是 fs.watch：
 * 游戏用的是 SQLite（WAL），写入不一定触发可靠的目录事件；而我们要的只是「有没有新行」，
 * 每 1.5 秒问一次 `MAX(time)` 比订阅事件稳得多，21 MB 的库实测毫秒级，对帧数没有影响。
 *
 * 三条纪律：
 * 1. 只读。原库永远以只读方式打开，打不开就复制副本读副本。
 * 2. 只增量。每个文件一个游标（秒），只读 `time > 游标`。
 * 3. 只认系统频道的第一人称消息。茗伊 2026-12-14 起把他人发言脱敏成 `*` / `……`，
 *    他人频道已不可信；账只从 `你获得` / `你花费` / `分配模式` / `发工资` 这四类系统消息来。
 */

/** 解析出的业务信号 */
export type ChatSignal =
  | {
      kind: 'settlement'
      characterKey: string
      file: string
      time: number
      settlement: Settlement
    }
  | { kind: 'trade'; characterKey: string; file: string; time: number; trade: Trade }
  | { kind: 'money-gain'; characterKey: string; file: string; time: number; cents: number }
  | { kind: 'auction-start'; characterKey: string; file: string; time: number; auction: AuctionStart }
  | { kind: 'subsidy'; characterKey: string; file: string; time: number; subsidy: Subsidy }
  | { kind: 'raid-name'; characterKey: string; file: string; time: number; dungeon: DungeonRef }
  /** 进本：`目前队伍分配模式为：拍团分配。` —— 新一场的开始 */
  | { kind: 'raid-start'; characterKey: string; file: string; time: number }
  /** 结算信号（发工资提示 / 发起收入分配），随后的到账才收口 */
  | { kind: 'settle-request'; characterKey: string; file: string; time: number }
  /** 本角色实付：`你花费[1金砖]购买了[元元衣·霸刀]` */
  | {
      kind: 'self-purchase'
      characterKey: string
      file: string
      time: number
      purchase: SelfPurchase
    }
  /** 探测到当前登录的角色（首次或变更） */
  | { kind: 'identity'; characterKey: string; file: string; time: number; self: SelfName }

export interface ChatlogWatcherOptions {
  onSignal: (signal: ChatSignal) => void
  onError?: (message: string) => void
  /** 轮询间隔，默认 1500ms */
  pollMs?: number
  /** 首次启动时回看多久，默认 3 天（够覆盖"今天打的副本"） */
  backfillMs?: number
  /** 单次增量读取上限，避免一次拉太多 */
  pageSize?: number
}

const DEFAULT_POLL_MS = 1500
const DEFAULT_BACKFILL_MS = 3 * 24 * 60 * 60 * 1000
const DEFAULT_PAGE_SIZE = 2000

export class ChatlogWatcher {
  private readonly pollMs: number
  private readonly backfillMs: number
  private readonly pageSize: number
  /** 文件 → 已处理到的时间（秒） */
  private cursors = new Map<string, number>()
  /** 文件 → 上次看到的 mtime，没变的文件直接跳过 */
  private mtimes = new Map<string, number>()
  private timer: NodeJS.Timeout | null = null
  private dataDir: string | null = null

  readonly stats = { polls: 0, files: 0, rows: 0, signals: 0 }
  /** 本角色探测；每个角色 key 各自独立，换角色不会串 */
  private readonly identity = new SelfIdentity()

  constructor(private readonly options: ChatlogWatcherOptions) {
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS
    this.backfillMs = options.backfillMs ?? DEFAULT_BACKFILL_MS
    this.pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE
  }

  get running(): boolean {
    return this.timer !== null
  }

  /** 开始监听；重复调用会重置游标（目录换了就走这里） */
  start(dataDir: string): void {
    this.stop()
    this.dataDir = dataDir
    mkdirSync(dataDir, { recursive: true })
    const since = Math.floor((Date.now() - this.backfillMs) / 1000)
    for (const ref of listChatDbs(dataDir)) {
      this.cursors.set(ref.file, since)
      this.mtimes.set(ref.file, 0)
    }
    this.timer = setInterval(() => this.pollOnce(), this.pollMs)
    // 启动即跑一轮，别等到下一次 tick
    this.pollOnce()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.cursors.clear()
    this.mtimes.clear()
    this.dataDir = null
  }

  /** 手动跑一轮；返回本轮新增的行数（测试与"立即刷新"都用它） */
  pollOnce(): number {
    if (!this.dataDir) return 0
    this.stats.polls += 1
    let added = 0

    for (const ref of listChatDbs(this.dataDir)) {
      const mtime = dbMtime(ref.file)
      const previous = this.mtimes.get(ref.file) ?? 0
      const known = this.cursors.has(ref.file)
      if (!known) {
        // 新出现的角色目录：从回看窗口开始，别漏掉刚登录那一段
        this.cursors.set(ref.file, Math.floor((Date.now() - this.backfillMs) / 1000))
      }
      // 文件没动过就跳过（首次仍要读，因为游标是回看窗口）
      if (mtime === previous && previous !== 0) continue
      this.mtimes.set(ref.file, mtime)
      this.stats.files += 1

      added += this.drain(ref.file, ref.characterKey)
    }

    return added
  }

  /** 把某个文件从游标位置读干净（分页拉，直到没有新行） */
  private drain(file: string, characterKey: string): number {
    let total = 0
    for (;;) {
      const since = this.cursors.get(file) ?? 0
      const rows = readChatRowsSince(file, since, this.pageSize)
      if (rows.length === 0) break
      for (const row of rows) {
        this.cursors.set(file, row.time)
        this.emit(characterKey, file, row)
        total += 1
      }
      this.stats.rows += rows.length
      if (rows.length < this.pageSize) break
    }
    // 游标推到库里的最大时间，避免同一秒内的重复读取
    const maxTime = readChatMaxTime(file)
    if (maxTime > (this.cursors.get(file) ?? 0)) this.cursors.set(file, maxTime)
    return total
  }

  private emit(characterKey: string, file: string, row: ChatRow): void {
    const push = (signal: ChatSignal): void => {
      this.stats.signals += 1
      this.options.onSignal(signal)
    }
    // 库里的 text 带尾随换行（`你获得：1688800。\n`），不 trim 会让所有 `^…$` 正则全部落空
    const text = (row.text ?? '').trim()
    const { time, type } = row

    // 先认人：后面所有「你…」的消息都归这位角色
    const self = this.identity.observe(characterKey, row)
    if (self) push({ kind: 'identity', characterKey, file, time, self })

    if (isSettleSignal(text)) {
      push({ kind: 'settle-request', characterKey, file, time })
      return
    }

    if (isRaidStart(text)) {
      push({ kind: 'raid-start', characterKey, file, time })
      return
    }

    // 旧库（12-14 20:03 之前）的结算广播，新库已不可得
    const settlement = parseSettlement(text)
    if (settlement) {
      push({ kind: 'settlement', characterKey, file, time, settlement })
      return
    }

    // 本角色实付：系统行「你花费…」，不依赖房间频道里别人的成交
    if (type === 'MSG_SYS') {
      const purchase = parseSelfPurchase(text)
      if (purchase) {
        push({ kind: 'self-purchase', characterKey, file, time, purchase })
        return
      }
    }

    // 副本名：自己的秘境宝藏 → 拍团箱子的三段式名 → 队内神兵玉匣分配；他人/全服广播一律不认
    const dungeon =
      parseDungeonFromTreasure(text) ??
      parseDungeonFromVault(text) ??
      parseDungeonFromAllocation(text)
    if (dungeon) {
      push({ kind: 'raid-name', characterKey, file, time, dungeon })
      return
    }

    if (type === 'MSG_MONEY') {
      const cents = parseMoneyGain(text)
      if (cents !== null) {
        push({ kind: 'money-gain', characterKey, file, time, cents })
        return
      }
    }

    const trade = parseTrade(text)
    if (trade) {
      push({ kind: 'trade', characterKey, file, time, trade })
      return
    }

    const auction = parseAuctionStart(text)
    if (auction) {
      push({ kind: 'auction-start', characterKey, file, time, auction })
      return
    }

    const subsidy = parseSubsidy(text)
    if (subsidy) {
      push({ kind: 'subsidy', characterKey, file, time, subsidy })
    }
  }
}

/** 便捷方法：从库里读一遍历史，返回按时间排序的结算（启动补账用） */
export function collectSettlements(
  file: string,
  sinceTime = 0
): Array<{ time: number; settlement: Settlement }> {
  const rows = readChatRowsSince(file, sinceTime, 100000)
  const result: Array<{ time: number; settlement: Settlement }> = []
  for (const row of rows) {
    const settlement = parseSettlement(row.text)
    if (settlement) result.push({ time: row.time, settlement })
  }
  return result
}

/** 角色层 key 的便捷再导出，调用方（store 层）常用 */
export { characterKeyOf }






