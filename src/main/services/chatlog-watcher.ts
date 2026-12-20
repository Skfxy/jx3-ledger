import { mkdirSync, watch } from 'node:fs'
import type { FSWatcher } from 'node:fs'
import { dirname } from 'node:path'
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
import { characterKeyOf, dbSignature, listChatDbs, readChatRowsSince, readChatRowsStable } from '@main/services/chatlog-reader'
import type { ChatRow } from '@main/services/chatlog-reader'

/**
 * 聊天记录监听。
 *
 * 触发方式是「目录事件唤醒 + 轮询兜底」：
 * - 每个角色的 `userdata/chat_log` 目录挂 fs.watch，文件一动就 80ms 防抖后跑一轮
 *   （事件只负责"叫醒"，不信任事件内容——Windows 上改名/写入的语义五花八门）；
 * - 每 1.5 秒的轮询保留作兜底，fs.watch 建不起来或报错时自动退回纯轮询；
 * - 每个文件记签名（大小 + mtime），签名没变不读库；
 * - 读库前后各校验一次文件签名，期间被游戏改写就丢弃本轮、下一轮重读。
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
      text?: string
    }
  | { kind: 'trade'; characterKey: string; file: string; time: number; trade: Trade; text?: string }
  | {
      kind: 'money-gain'
      characterKey: string
      file: string
      time: number
      cents: number
      /** 同一时刻附近还伴随休闲点/帮会资金/任务/物品奖励，多半是日常奖励而不是工资 */
      rewardBundle?: boolean
      text?: string
    }
  | {
      kind: 'auction-start'
      characterKey: string
      file: string
      time: number
      auction: AuctionStart
      text?: string
    }
  | {
      kind: 'subsidy'
      characterKey: string
      file: string
      time: number
      subsidy: Subsidy
      text?: string
    }
  | {
      kind: 'raid-name'
      characterKey: string
      file: string
      time: number
      dungeon: DungeonRef
      text?: string
    }
  /** 进本：`目前队伍分配模式为：拍团分配。` —— 新一场的开始 */
  | { kind: 'raid-start'; characterKey: string; file: string; time: number; text?: string }
  /** 结算信号（发工资提示 / 发起收入分配），随后的到账才收口 */
  | { kind: 'settle-request'; characterKey: string; file: string; time: number; text?: string }
  /** 本角色实付：`你花费[1金砖]购买了[元元衣·霸刀]` */
  | {
      kind: 'self-purchase'
      characterKey: string
      file: string
      time: number
      purchase: SelfPurchase
      text?: string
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
  /** 文件 → 已处理完的文件签名（大小:mtime） */
  private signatures = new Map<string, string>()
  /** chat_log 目录 → fs.watch 句柄 */
  private watchers = new Map<string, FSWatcher>()
  private wakeTimer: NodeJS.Timeout | null = null
  private timer: NodeJS.Timeout | null = null
  private dataDir: string | null = null

  readonly stats = { polls: 0, files: 0, rows: 0, signals: 0, watchWakes: 0, unstable: 0 }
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
    }
    this.syncWatches()
    this.timer = setInterval(() => this.pollOnce(), this.pollMs)
    // 启动即跑一轮，别等到下一次 tick
    this.pollOnce()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer)
      this.wakeTimer = null
    }
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close()
      } catch {
        // 已经关掉就跳过
      }
    }
    this.watchers.clear()
    this.cursors.clear()
    this.signatures.clear()
    this.dataDir = null
  }

  /** 给每个角色的 chat_log 目录挂 fs.watch；建不起来就静默退回轮询 */
  private syncWatches(): void {
    if (!this.dataDir) return
    const dirs = new Set(listChatDbs(this.dataDir).map((ref) => dirname(ref.file)))

    for (const [dir, watcher] of this.watchers) {
      if (dirs.has(dir)) continue
      try {
        watcher.close()
      } catch {
        // 忽略
      }
      this.watchers.delete(dir)
    }

    for (const dir of dirs) {
      if (this.watchers.has(dir)) continue
      try {
        const watcher = watch(dir, { persistent: false }, () => this.schedulePoll())
        watcher.on('error', () => {
          // 目录被删/句柄失效：摘掉它，轮询兜底继续工作
          try {
            watcher.close()
          } catch {
            // 忽略
          }
          this.watchers.delete(dir)
        })
        watcher.unref?.()
        this.watchers.set(dir, watcher)
      } catch {
        // Windows 目录受限或目录刚消失：本轮不挂，靠 1.5s 轮询
      }
    }
  }

  /** 目录事件防抖：一波写入只跑一轮 */
  private schedulePoll(): void {
    if (this.wakeTimer) return
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null
      this.stats.watchWakes += 1
      this.pollOnce()
    }, 80)
    this.wakeTimer.unref?.()
  }

  /**
   * 手动跑一轮；返回本轮新增的行数（测试与"立即刷新"都用它）。
   * force=true 时忽略签名，把所有库都重读一遍（游戏退出后的最后补扫用）。
   */
  pollOnce(force = false): number {
    if (!this.dataDir) return 0
    this.stats.polls += 1
    let added = 0
    this.syncWatches()

    for (const ref of listChatDbs(this.dataDir)) {
      const signature = dbSignature(ref.file)
      if (!signature) continue
      if (!force && this.signatures.get(ref.file) === signature) continue

      if (!this.cursors.has(ref.file)) {
        // 新出现的角色目录（或新库）：从回看窗口开始，别漏掉刚登录那一段
        this.cursors.set(ref.file, Math.floor((Date.now() - this.backfillMs) / 1000))
      }
      this.stats.files += 1

      const result = this.drain(ref.file, ref.characterKey)
      added += result.added
      if (result.complete) {
        this.signatures.set(ref.file, signature)
      } else {
        // 读取期间文件变了：不记签名，下一轮重读
        this.signatures.delete(ref.file)
        this.stats.unstable += 1
      }
    }

    return added
  }

  /** 把某个文件从游标位置读干净（分页拉，直到没有新行）；文件在读取期间被改写则返回 complete=false */
  private drain(file: string, characterKey: string): { added: number; complete: boolean } {
    let total = 0
    for (;;) {
      const since = this.cursors.get(file) ?? 0
      const { stable, rows } = readChatRowsStable(file, since, this.pageSize)
      if (!stable) return { added: total, complete: false }
      if (rows.length === 0) break
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index]
        this.cursors.set(file, row.time)
        this.emit(characterKey, file, row, rows, index)
        total += 1
      }
      this.stats.rows += rows.length
      if (rows.length < this.pageSize) break
    }
    return { added: total, complete: true }
  }

  private emit(
    characterKey: string,
    file: string,
    row: ChatRow,
    batch?: ChatRow[],
    index?: number
  ): void {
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
      push({ kind: 'settle-request', characterKey, file, time, text })
      return
    }

    if (isRaidStart(text)) {
      push({ kind: 'raid-start', characterKey, file, time, text })
      return
    }

    // 旧库（12-14 20:03 之前）的结算广播，新库已不可得
    const settlement = parseSettlement(text)
    if (settlement) {
      push({ kind: 'settlement', characterKey, file, time, settlement, text })
      return
    }

    // 本角色实付：系统行「你花费…」，不依赖房间频道里别人的成交
    if (type === 'MSG_SYS') {
      const purchase = parseSelfPurchase(text)
      if (purchase) {
        push({ kind: 'self-purchase', characterKey, file, time, purchase, text })
        return
      }
    }

    // 副本名：自己的秘境宝藏 → 拍团箱子的三段式名 → 队内神兵玉匣分配；他人/全服广播一律不认
    const dungeon =
      parseDungeonFromTreasure(text) ??
      parseDungeonFromVault(text) ??
      parseDungeonFromAllocation(text)
    if (dungeon) {
      push({ kind: 'raid-name', characterKey, file, time, dungeon, text })
      return
    }

    if (type === 'MSG_MONEY') {
      const cents = parseMoneyGain(text)
      if (cents !== null) {
        const rewardBundle =
          batch !== undefined && index !== undefined ? isRewardBundle(batch, index) : false
        push({
          kind: 'money-gain',
          characterKey,
          file,
          time,
          cents,
          ...(rewardBundle ? { rewardBundle: true } : {}),
          text
        })
        return
      }
    }

    const trade = parseTrade(text)
    if (trade) {
      push({ kind: 'trade', characterKey, file, time, trade, text })
      return
    }

    const auction = parseAuctionStart(text)
    if (auction) {
      push({ kind: 'auction-start', characterKey, file, time, auction, text })
      return
    }

    const subsidy = parseSubsidy(text)
    if (subsidy) {
      push({ kind: 'subsidy', characterKey, file, time, subsidy, text })
    }
  }
}

/**
 * 判断一笔到账是不是「日常/任务奖励批次」的一部分。
 * 真机样本：休闲点、帮会资金、周任务活跃、赛季荣誉、你获得：[物品] 与 250 金/1041.67 金
 * 几乎总在同一两秒内一起出现；工资到账则通常是单独一条（旁边最多有离队/团队聊天）。
 * 没有这层区分的话，「团长没发结算信号、直接发工资」的兜底规则会把打本途中的
 * 任务/活动奖励误当成工资给场次收口。
 */
const REWARD_BUNDLE_TYPES = new Set([
  'MSG_CONTRIBUTE',
  'MSG_TONG_FUND',
  'MSG_REPUTATION',
  'MSG_ARCHITECTURE'
])
const REWARD_BUNDLE_SYS =
  /周任务活跃|赛季荣誉|历练值|你已完成了\[|账号共享任务\[|代币道具|奇遇/
const REWARD_BUNDLE_ITEM = /^你获得[：:]\s*\[/
const REWARD_BUNDLE_WINDOW_SECONDS = 2

function isRewardBundle(rows: ChatRow[], index: number): boolean {
  const current = rows[index]
  if (!current) return false
  for (let i = 0; i < rows.length; i += 1) {
    if (i === index) continue
    const other = rows[i]
    if (!other || Math.abs(other.time - current.time) > REWARD_BUNDLE_WINDOW_SECONDS) continue
    if (REWARD_BUNDLE_TYPES.has(other.type)) return true
    const otherText = (other.text ?? '').trim()
    if (other.type === 'MSG_SYS' && REWARD_BUNDLE_SYS.test(otherText)) return true
    if (other.type === 'MSG_ITEM' && REWARD_BUNDLE_ITEM.test(otherText)) return true
  }
  return false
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






