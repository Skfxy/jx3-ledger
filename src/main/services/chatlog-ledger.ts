import type Database from 'better-sqlite3'
import { DEFAULT_MIN_RAID_SIZE } from '@shared/constants'
import type { DungeonRef, Settlement } from '@main/services/chatlog-parse'
import { recomputeTotals } from '@main/services/ledger-store'
import type { ChatSignal } from '@main/services/chatlog-watcher'

/**
 * 聊天记录 → 账本入库。
 *
 * 口径（用户 2026-12-11 明确）：**收入按「每人底薪」记**，
 * 也就是这一场我到手的那份；拍团总收入/补贴/可用分配写进备注供核对，
 * 不塞进 income_total —— 一列里混着「整场总额」和「我的收入」是没法对账的。
 *
 * 一次结算 = 一条 raids + 若干 raid_accounts：
 * - 收入：底薪（kind=salary），若补贴里有我这个角色，再补一条（kind=subsidy）
 * - 支出：本场我竞拍买下的装备（kind=trade，来自房间频道的「花费…购买了」）
 *
 * 去重：同人数（允许 ±1，中途换人）× `ended_at` ±10 分钟 → 视为同一场重算。
 * 真机实测同一场可能广播两条结算（团长补录补贴后总额与人数都会变），
 * 命中既有账时**覆盖金额与明细**，而不是新增一场；`totals_locked` 的账不碰。
 */

type Db = Database.Database

/** 角色档案（由在场库解析出来） */
export interface ChatlogCharacter {
  name: string
  server: string
}

export interface ChatlogLedgerOptions {
  /** 数据库句柄；未初始化时返回 null，信号会被跳过而不是崩 */
  getDb: () => Db | null
  /** `<guid>@zhcn_hd` → 角色名/区服；拿不到就用 guid 兜底 */
  resolveCharacter?: (characterKey: string) => ChatlogCharacter | null
  /** 场次名的兜底文案 */
  fallbackDungeonName?: string
  /** 计时注入，测试用 */
  now?: () => number
}

export interface ChatlogOutcome {
  action: 'created' | 'updated' | 'skipped'
  raidId?: number
  reason?: string
}

interface PendingExpense {
  buyer: string
  item: string
  gold: number
  time: number
}

interface PendingSubsidy {
  character: string
  gold: number
  time: number
}

/** 一个角色当前的"进行中"上下文 */
interface CharacterBuffer {
  /** 最早一条上架/副本名/成交的时间（秒） */
  startAt: number | null
  dungeon: DungeonRef | null
  expenses: PendingExpense[]
  subsidies: PendingSubsidy[]
}

/** 同一场结算的重算窗口：10 分钟（副本之间至少隔十几分钟） */
export const SETTLE_REUSE_WINDOW_SECONDS = 600
/** 缓冲超过这么久没有结算就丢掉，免得把两天的账串起来 */
const BUFFER_TTL_SECONDS = 6 * 3600

export class ChatlogLedger {
  private readonly buffers = new Map<string, CharacterBuffer>()

  constructor(private readonly options: ChatlogLedgerOptions) {}

  /** 处理一个信号；返回这次对账本做了什么（便于测试与日志） */
  handle(signal: ChatSignal): ChatlogOutcome {
    switch (signal.kind) {
      case 'raid-name': {
        const buffer = this.bufferOf(signal.characterKey, signal.time)
        // 受伤喊话（带人数/难度）比秘境宝箱更可信，只允许更可信的覆盖
        if (!buffer.dungeon || signal.dungeon.rank > buffer.dungeon.rank) {
          buffer.dungeon = signal.dungeon
        }
        return { action: 'skipped', reason: 'buffered' }
      }

      case 'auction-start':
        this.touch(signal.characterKey, signal.time)
        return { action: 'skipped', reason: 'buffered' }

      case 'trade': {
        const buffer = this.touch(signal.characterKey, signal.time)
        // 0 金的成交（分配五行石、白送的散件）只是频道的噪音，记进来只会把明细撑爆
        if (signal.trade.gold <= 0) return { action: 'skipped', reason: 'zero-gold' }
        buffer.expenses.push({
          buyer: signal.trade.buyer,
          item: signal.trade.item,
          gold: signal.trade.gold,
          time: signal.time
        })
        return { action: 'skipped', reason: 'buffered' }
      }

      case 'subsidy': {
        const buffer = this.touch(signal.characterKey, signal.time)
        buffer.subsidies.push({
          character: signal.subsidy.character,
          gold: signal.subsidy.gold,
          time: signal.time
        })
        return { action: 'skipped', reason: 'buffered' }
      }

      case 'money-gain':
        // 到账金额只用来核对底薪（见 chatlog-parse 的 isWageGain），不单独入账
        return { action: 'skipped', reason: 'verify-only' }

      case 'settlement':
        return this.settle(signal)

      default:
        return { action: 'skipped', reason: 'unknown-signal' }
    }
  }

  private bufferOf(characterKey: string, time: number): CharacterBuffer {
    const existing = this.buffers.get(characterKey)
    if (existing && time - (existing.startAt ?? time) > BUFFER_TTL_SECONDS) {
      // 隔太久，旧缓冲作废
      this.buffers.delete(characterKey)
    }
    const buffer = this.buffers.get(characterKey)
    if (buffer) {
      if (buffer.startAt === null || time < buffer.startAt) buffer.startAt = time
      return buffer
    }
    const created: CharacterBuffer = {
      startAt: time,
      dungeon: null,
      expenses: [],
      subsidies: []
    }
    this.buffers.set(characterKey, created)
    return created
  }

  private touch(characterKey: string, time: number): CharacterBuffer {
    return this.bufferOf(characterKey, time)
  }

  private settle(signal: Extract<ChatSignal, { kind: 'settlement' }>): ChatlogOutcome {
    const db = this.options.getDb()
    if (!db) return { action: 'skipped', reason: 'no-db' }
    const { characterKey, time, file, settlement } = signal
    const character = this.resolveCharacter(characterKey)
    const characterId = upsertCharacter(db, character.name, character.server, characterKey)

    const hash = contentHashOf(characterKey, time)
    const existing = findReusableRaid(this.options.getDb() as Db, time, settlement.headCount)

    const buffer = this.buffers.get(characterKey)
    const endedAt = isoOf(time)
    // 重算时缓冲已经被第一条结算清空了，这时必须沿用既有账上的副本名与开场时间，
    // 否则同一场的第二条结算会把它覆盖成「未知副本」并把时长压成 0。
    // 开场时间只许往前调（结算之后又来一条房间消息会开一个新缓冲，拿它当开场就晚了）。
    const candidateStart = buffer ? isoOf(buffer.startAt ?? time) : isoOf(time)
    const startedAt =
      existing && existing.started_at < candidateStart ? existing.started_at : candidateStart
    const dungeonName =
      buffer?.dungeon?.name ??
      existing?.dungeon_name ??
      this.options.fallbackDungeonName ??
      '未知副本（聊天记录）'
    const difficulty = buffer?.dungeon?.difficulty ?? existing?.difficulty ?? null
    const includeInStats = settlement.headCount >= DEFAULT_MIN_RAID_SIZE ? 1 : 0

    let raidId: number
    let action: 'created' | 'updated'

    if (existing) {
      if (existing.locked === 1) {
        return { action: 'skipped', reason: 'totals-locked', raidId: existing.id }
      }
      raidId = existing.id
      action = 'updated'
      db
        .prepare(
          `UPDATE raids SET
             started_at = ?, ended_at = ?, player_count = ?, player_count_confirmed = 1,
             include_in_stats = ?, dungeon_name = ?, difficulty = ?, source_file = ?, note = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          startedAt,
          endedAt,
          settlement.headCount,
          includeInStats,
          dungeonName,
          difficulty,
          file,
          noteOf(settlement),
          isoOf(this.nowSeconds()),
          raidId
        )
      // 重算：明细整组重写，避免昨天那条底薪还挂在账上
      db.prepare('DELETE FROM raid_accounts WHERE raid_id = ?').run(raidId)
    } else {
      const info = db
        .prepare(
          `INSERT INTO raids (
             character_id, dungeon_name, difficulty, started_at, ended_at,
             player_count, player_count_confirmed, include_in_stats,
             status, source, source_file, content_hash,
             income_total, expense_total, net_total, note, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 'auto', ?, ?, 0, 0, 0, ?, ?, ?)`
        )
        .run(
          characterId,
          dungeonName,
          difficulty,
          startedAt,
          endedAt,
          settlement.headCount,
          includeInStats,
          includeInStats === 1 ? 'draft' : 'excluded',
          file,
          hash,
          noteOf(settlement),
          isoOf(this.nowSeconds()),
          isoOf(this.nowSeconds())
        )
      raidId = Number(info.lastInsertRowid)
      action = 'created'
    }

    const inserted = this.writeAccounts(raidId, character.name, settlement, buffer, time)
    recomputeTotals(db, raidId)
    // 结算完成，缓冲清空；同一场的重算由 content_hash 兜住
    this.buffers.delete(characterKey)

    if (action === 'created') return { action, raidId }
    return { action, raidId, reason: `${inserted} 条明细` }
  }

  private writeAccounts(
    raidId: number,
    name: string,
    settlement: Settlement,
    buffer: CharacterBuffer | undefined,
    time: number
  ): number {
    const db = this.options.getDb()
    if (!db) return 0
    const insert = db.prepare(
      `INSERT INTO raid_accounts (
         raid_id, record_key, character_name, counterparty, direction, amount, kind, map_id, occurred_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
    )
    let count = 0

    // 1) 本角色底薪
    insert.run(raidId, 'chat:salary', name, null, 'income', settlement.baseGold, 'salary', isoOf(time))
    count += 1

    // 2) 本角色拿到的补贴（补贴名单里点到我）
    for (const subsidy of buffer?.subsidies ?? []) {
      if (subsidy.character !== name) continue
      if (subsidy.gold <= 0) continue
      insert.run(
        raidId,
        `chat:subsidy:${subsidy.time}`,
        name,
        null,
        'income',
        subsidy.gold,
        'subsidy',
        isoOf(subsidy.time)
      )
      count += 1
    }

    // 3) 本角色买下的装备（支出）；别人买的不进我的账
    for (const expense of buffer?.expenses ?? []) {
      if (expense.buyer !== name) continue
      insert.run(
        raidId,
        `chat:trade:${expense.time}:${expense.item}`,
        name,
        null,
        'expense',
        expense.gold,
        'trade',
        isoOf(expense.time)
      )
      count += 1
    }

    return count
  }

  private resolveCharacter(characterKey: string): ChatlogCharacter {
    const resolved = this.options.resolveCharacter?.(characterKey)
    if (resolved) return resolved
    // 兜底：`432345564259376294@zhcn_hd` → 用 guid 当名字，至少不会丢账
    const guid = characterKey.split('@')[0] || characterKey
    return { name: guid, server: '未知' }
  }

  private nowSeconds(): number {
    return this.options.now ? this.options.now() : Date.now()
  }
}

/** `chat:<角色 key>:<Unix 秒>`；同一场重算不新建，靠时间邻近判定 */
export function contentHashOf(characterKey: string, time: number): string {
  return `chat:${characterKey}:${time}`
}

/**
 * 找"这可能是同一场"的既有账：同人数、结束时间在 ±10 分钟内、且是聊天记录记的。
 *
 * 为什么不按「总收入 + 人数」做键：真机上同一场会广播两条结算，而且**总额还会变**
 * （团长补钱、补录补贴后重算），按金额做键会把一场记成两场。
 * 副本之间至少隔十几分钟，10 分钟的窗口足够把"重算"和"下一场"分开。
 */
export function findReusableRaid(
  db: Db,
  time: number,
  headCount: number
): { id: number; locked: number; dungeon_name: string; difficulty: string | null; started_at: string } | undefined {
  // 用字符串区间比较（'YYYY-MM-DD HH:mm:ss' 可直接字典序比较），避开 SQLite 的时区换算坑
  const from = isoOf(time - SETTLE_REUSE_WINDOW_SECONDS)
  const to = isoOf(time + SETTLE_REUSE_WINDOW_SECONDS)
  return db
    .prepare(
      `SELECT id, totals_locked AS locked, dungeon_name, difficulty, started_at FROM raids
        WHERE source = 'auto'
          AND content_hash LIKE 'chat:%'
          AND ended_at BETWEEN ? AND ?
          AND player_count BETWEEN ? AND ?
        ORDER BY ended_at DESC
        LIMIT 1`
    )
    .get(from, to, headCount - 1, headCount + 1) as
    | { id: number; locked: number; dungeon_name: string; difficulty: string | null; started_at: string }
    | undefined
}

/** 备注里留整场口径，方便用户核对「底薪 × 人数」和「总收入」是否自洽 */
export function noteOf(settlement: Settlement): string {
  return `拍团总收入 ${settlement.totalGold} 金 · 补贴 ${settlement.subsidyGold} 金 · 可用 ${settlement.payableGold} 金 · ${settlement.headCount} 人`
}

function upsertCharacter(db: Db, name: string, server: string, label: string): number {
  const existing = db
    .prepare('SELECT id FROM characters WHERE name = ? AND server = ?')
    .get(name, server) as { id: number } | undefined
  if (existing) {
    if (label) {
      db.prepare('UPDATE characters SET role_dir = ?, updated_at = ? WHERE id = ?').run(
        label,
        isoOf(Math.floor(Date.now() / 1000)),
        existing.id
      )
    }
    return existing.id
  }
  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, ?, NULL, 0, ?, ?, ?)`
    )
    .run(name, server, label || null, isoOf(Math.floor(Date.now() / 1000)), isoOf(Math.floor(Date.now() / 1000)))
  return Number(info.lastInsertRowid)
}

/** Unix 秒 → 'YYYY-MM-DD HH:mm:ss'（本地时区，和 raids 里其它时间一致） */
export function isoOf(seconds: number): string {
  const date = new Date(seconds * 1000)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}









