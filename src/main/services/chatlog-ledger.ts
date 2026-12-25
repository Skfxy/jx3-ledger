import type Database from 'better-sqlite3'
import type { DungeonRef } from '@main/services/chatlog-parse'
import {
  guidOfRoleDir,
  isPlaceholderCharacterName,
  listCharactersForGuid,
  mergePlaceholderInto
} from '@main/services/character-repair'
import { recomputeTotals } from '@main/services/ledger-store'
import { isRaidTombstoned } from '@main/services/ledger-delete'
import type { ChatSignal } from '@main/services/chatlog-watcher'

/**
 * 聊天记录 → 账本入库。
 *
 * 2026-12-14 之后的口径（脱敏后唯一还站得住的那条路）：
 *
 *   进本 `目前队伍分配模式为：拍团分配。`
 *     → 结算信号 `将通过邮件发放工资` / `分配者正发起收入分配`
 *     → 180 秒内第一条 `你获得：N`（纯数字，单位分）
 *
 * 收入只认第三步的到账金额：它是**我实际拿到的钱**，不用拿底薪×人数去猜。
 * 支出只认 `你花费[X]购买了[物品]`（系统频道第一人称），别人买的一律不进我的账。
 * 只为有到账的场次建账：工资全走邮件、聊天里没留下到账记录的场次宁可空着，不编造。
 *
 * 场次是「会话」而不是「一段连续时间」：真机上 12-02 进本后一直没退团，
 * 12-08 的结算广播落在同一个拍团模式里，所以一场的边界由**结算**划定。
 *
 * 2026-12-20 补充：团长可以跳过「发起收入分配」直接发工资，此时聊天里只有一条
 * 独立的 `你获得：97000。`（970 金）。没有结算信号时，用会话兜底收口：
 * 拍团会话内已经拿到副本名、开场满 5 分钟、到账 ≥ 50 金，且不是休闲点/任务奖励批次。
 */

type Db = Database.Database

/** 角色档案（由在场库或身份探测解析出来） */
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
  /** 本次收口对应的角色名（created/updated 时带） */
  characterName?: string
  /** 本次收口对应的副本名（created/updated 时带） */
  dungeonName?: string
  /** 触发收口的到账时间（Unix 秒），用于判断是否实时事件 */
  eventAt?: number
}

interface BufferedPurchase {
  item: string
  gold: number
  time: number
  text?: string
}

interface ChatSourceEntry {
  kind: 'settle' | 'income' | 'purchase' | 'dungeon'
  time: number
  text: string
}

/** 一个角色的当前场次 */
interface RaidSession {
  startedAt: number
  lastAt: number
  dungeon: DungeonRef | null
  /** 副本名信号对应的聊天原文（来源留档用） */
  dungeonSource: { time: number; text: string } | null
  purchases: BufferedPurchase[]
  /** 收到结算信号的时间；到账必须落在它之后 */
  pendingAt: number | null
  /** 结算信号（发工资/发起分配）的聊天原文 */
  settleText: string | null
  /** 等多久的到账：新库 180 秒，旧库的底薪广播留 600 秒（实测到账在 4 分钟后） */
  pendingWait: number
  /** 已收口的那条 raids.id；收了口还要接一段「尾巴支出」 */
  raidId: number | null
  finalizedAt: number | null
}

/** 结算信号之后等多久的到账（真机实测 30~60 秒） */
export const SETTLE_WAIT_SECONDS = 180
/** 旧库底薪广播之后等多久的到账（11-30 那场隔了 4 分半） */
export const LEGACY_WAIT_SECONDS = 600
/** 收口后仍归本场的尾巴支出窗口（拍完最后一件装备常常在发工资之后） */
export const POST_SETTLE_TAIL_SECONDS = 600
/** 同一场重算的窗口：10 分钟（副本之间至少隔十几分钟） */
export const SETTLE_REUSE_WINDOW_SECONDS = 600
/** 没有结算信号时，直接发工资的到账门槛：50 金（小怪/拾取一般是 10 金） */
export const DIRECT_WAGE_MIN_CENTS = 50 * 100
/** 没有结算信号时，至少要进本/拿到副本名这么久才认直接发工资 */
export const DIRECT_WAGE_MIN_ELAPSED_SECONDS = 300
/** 这么久没有任何动静就当成新的一场 */
const SESSION_IDLE_SECONDS = 4 * 3600
/** 没抓到进本消息时，这么近的副本名可以借用 */
const DUNGEON_ADOPT_SECONDS = 6 * 3600

export class ChatlogLedger {
  private readonly sessions = new Map<string, RaidSession>()
  /** 最近一次看到的副本名，用于补齐「没抓到进本消息」的场次 */
  private readonly lastDungeon = new Map<
    string,
    { dungeon: DungeonRef; time: number; text?: string }
  >()

  constructor(private readonly options: ChatlogLedgerOptions) {}

  /** 处理一个信号；返回这次对账本做了什么（便于测试与日志） */
  handle(signal: ChatSignal): ChatlogOutcome {
    switch (signal.kind) {
      case 'raid-start': {
        this.sessions.set(signal.characterKey, newSession(signal.time))
        return { action: 'skipped', reason: 'session-opened' }
      }

      case 'raid-name': {
        this.lastDungeon.set(signal.characterKey, {
          dungeon: signal.dungeon,
          time: signal.time,
          text: signal.text
        })
        const session = this.liveSession(signal.characterKey, signal.time)
        if (!session) return { action: 'skipped', reason: 'name-only' }
        if (!session.dungeon || signal.dungeon.rank > session.dungeon.rank) {
          session.dungeon = signal.dungeon
          session.dungeonSource = signal.text ? { time: signal.time, text: signal.text } : null
        }
        return { action: 'skipped', reason: 'buffered' }
      }

      case 'self-purchase': {
        const session = this.liveSession(signal.characterKey, signal.time)
        if (!session) return { action: 'skipped', reason: 'no-session' }

        // 收了口还在尾巴窗口里：直接补进刚结算的那场
        if (session.finalizedAt !== null) {
          if (signal.time - session.finalizedAt > POST_SETTLE_TAIL_SECONDS) {
            return { action: 'skipped', reason: 'tail-expired' }
          }
          if (session.raidId === null) return { action: 'skipped', reason: 'no-raid' }
          if (signal.purchase.gold <= 0) return { action: 'skipped', reason: 'zero-gold' }
          const db = this.options.getDb()
          if (!db) return { action: 'skipped', reason: 'no-db' }
          const alive = db.prepare('SELECT 1 AS hit FROM raids WHERE id = ?').get(session.raidId)
          if (!alive) {
            session.raidId = null
            return { action: 'skipped', reason: 'raid-deleted' }
          }
          this.insertExpense(session.raidId, signal.purchase, signal.time, signal.characterKey, signal.text)
          return { action: 'updated', raidId: session.raidId, reason: 'tail-expense' }
        }

        if (signal.purchase.gold <= 0) return { action: 'skipped', reason: 'zero-gold' }
        session.purchases.push({
          item: signal.purchase.item,
          gold: signal.purchase.gold,
          time: signal.time,
          text: signal.text
        })
        return { action: 'skipped', reason: 'buffered' }
      }

      case 'settle-request': {
        const session = this.liveSession(signal.characterKey, signal.time) ?? this.startSession(signal.characterKey, signal.time)
        session.pendingAt = signal.time
        session.pendingWait = SETTLE_WAIT_SECONDS
        session.settleText = signal.text ?? null
        return { action: 'skipped', reason: 'waiting-money' }
      }

      case 'money-gain': {
        let session = this.liveSession(signal.characterKey, signal.time)
        if (!session && this.hasRecentDungeon(signal.characterKey, signal.time)) {
          session = this.startSession(signal.characterKey, signal.time)
        }
        if (!session || session.finalizedAt !== null) return { action: 'skipped', reason: 'no-pending' }

        if (session.pendingAt !== null) {
          if (signal.time - session.pendingAt > session.pendingWait) {
            return { action: 'skipped', reason: 'too-late' }
          }
          // 单位是分
          return this.settle(
            signal.characterKey,
            session,
            Math.round(signal.cents / 100),
            signal.time,
            signal.file,
            signal.text
          )
        }

        // 没有收到「发起收入分配 / 邮件发工资」：团长直接发了工资。
        // 必须同时满足：有副本名、开场满 5 分钟、到账 ≥ 50 金、不是日常奖励批次。
        if (!isDirectWageCandidate(session, signal)) {
          return { action: 'skipped', reason: 'no-pending' }
        }
        return this.settle(
          signal.characterKey,
          session,
          Math.round(signal.cents / 100),
          signal.time,
          signal.file,
          signal.text
        )
      }

      // 旧库（12-14 20:03 之前）的团长广播：只当作"这就要发钱了"的预告，
      // 真正的收入仍然等到账金额。脱敏后这条没了，新库完全靠 settle-request。
      case 'settlement': {
        const session =
          this.liveSession(signal.characterKey, signal.time) ?? this.startSession(signal.characterKey, signal.time)
        if (session.finalizedAt !== null) return { action: 'skipped', reason: 'already-settled' }
        session.pendingAt = signal.time
        session.pendingWait = LEGACY_WAIT_SECONDS
        session.settleText = signal.text ?? null
        return { action: 'skipped', reason: 'waiting-money' }
      }

      case 'identity':
        return { action: 'skipped', reason: 'identity' }

      case 'trade':
      case 'auction-start':
      case 'subsidy':
        return { action: 'skipped', reason: 'ignored' }

      default:
        return { action: 'skipped', reason: 'unknown-signal' }
    }
  }

  /** 最近 6 小时内见过副本名（进本消息没抓到时的兜底） */
  private hasRecentDungeon(characterKey: string, time: number): boolean {
    const adopted = this.lastDungeon.get(characterKey)
    return adopted !== undefined && time - adopted.time <= DUNGEON_ADOPT_SECONDS
  }

  /** 取当前场次；太久没动静就当没有 */
  private liveSession(characterKey: string, time: number): RaidSession | null {
    const session = this.sessions.get(characterKey)
    if (!session) return null
    if (time - session.lastAt > SESSION_IDLE_SECONDS) {
      this.sessions.delete(characterKey)
      return null
    }
    session.lastAt = time
    return session
  }

  /** 没有进本消息时兜一个场次：能借到最近的副本名就把它当开场时间 */
  private startSession(characterKey: string, time: number): RaidSession {
    const adopted = this.lastDungeon.get(characterKey)
    const usable = adopted && time - adopted.time <= DUNGEON_ADOPT_SECONDS ? adopted : null
    const session = newSession(usable ? usable.time : time)
    session.dungeon = usable?.dungeon ?? null
    session.dungeonSource = usable?.text ? { time: usable.time, text: usable.text } : null
    this.sessions.set(characterKey, session)
    return session
  }

  private settle(
    characterKey: string,
    session: RaidSession,
    income: number,
    atTime: number,
    file: string,
    incomeText?: string
  ): ChatlogOutcome {
    const db = this.options.getDb()
    if (!db) return { action: 'skipped', reason: 'no-db' }

    const hash = contentHashOf(characterKey, atTime)
    const endedAt = isoOf(atTime)
    const windowFrom = isoOf(atTime - SETTLE_REUSE_WINDOW_SECONDS)
    const windowTo = isoOf(atTime + SETTLE_REUSE_WINDOW_SECONDS)
    // 用户删除过这一场：即使重启回看聊天记录，也不再重建账目/角色
    if (isRaidTombstoned(db, hash, characterKey, windowFrom, windowTo)) {
      session.finalizedAt = atTime
      session.raidId = null
      session.pendingAt = null
      session.settleText = null
      session.purchases = []
      return { action: 'skipped', reason: 'user-deleted' }
    }

    const character = this.resolveCharacter(characterKey)
    const characterId = upsertCharacter(db, character.name, character.server, characterKey)
    const existing = findReusableRaid(db, atTime, hash)

    const dungeonName =
      session.dungeon?.name ??
      this.lastDungeon.get(characterKey)?.dungeon.name ??
      this.options.fallbackDungeonName ??
      '未知副本（聊天记录）'
    const difficulty = session.dungeon?.difficulty ?? null
    const startedAt = isoOf(Math.min(session.startedAt, atTime))
    // 结算信号的时刻在收口时会被清空，进账来源的排序要它
    const settleAt = session.pendingAt ?? atTime

    // 来源消息：只留系统/第一人称确认过的原文，供详情页追溯
    // （本角色购买的来源由 insertExpense 写入，别在这里重复写）
    const sources: ChatSourceEntry[] = []
    if (session.settleText) sources.push({ kind: 'settle', time: settleAt, text: session.settleText })
    if (incomeText) sources.push({ kind: 'income', time: atTime, text: incomeText })
    const dungeonText = session.dungeonSource ?? this.lastDungeon.get(characterKey)
    if (dungeonText?.text) {
      sources.push({ kind: 'dungeon', time: dungeonText.time, text: dungeonText.text })
    }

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
             started_at = ?, ended_at = ?, dungeon_name = ?, difficulty = ?, source_file = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          existing.started_at < startedAt ? existing.started_at : startedAt,
          endedAt,
          dungeonName,
          difficulty,
          file,
          isoOf(this.nowSeconds()),
          raidId
        )
      // 重算：明细整组重写，避免上一轮的金额还挂在账上
      db.prepare('DELETE FROM raid_accounts WHERE raid_id = ?').run(raidId)
      db.prepare('DELETE FROM raid_chat_sources WHERE raid_id = ?').run(raidId)
    } else {
      const info = db
        .prepare(
          `INSERT INTO raids (
             character_id, dungeon_name, difficulty, started_at, ended_at,
             player_count, player_count_confirmed, include_in_stats,
             status, source, source_file, content_hash,
             income_total, expense_total, net_total, note, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, NULL, 0, 1, 'draft', 'auto', ?, ?, 0, 0, 0, NULL, ?, ?)`
        )
        .run(
          characterId,
          dungeonName,
          difficulty,
          startedAt,
          endedAt,
          file,
          hash,
          isoOf(this.nowSeconds()),
          isoOf(this.nowSeconds())
        )
      raidId = Number(info.lastInsertRowid)
      action = 'created'
    }

    // 收入：这一场实际到账
    db.prepare(
      `INSERT INTO raid_accounts (
         raid_id, record_key, character_name, counterparty, direction, amount, kind, map_id, occurred_at
       ) VALUES (?, 'chat:income', ?, NULL, 'income', ?, 'salary', NULL, ?)`
    ).run(raidId, character.name, income, endedAt)

    // 支出：本场自己拍的装备（含结算前的所有成交）
    for (const purchase of session.purchases) {
      this.insertExpense(raidId, purchase, purchase.time, characterKey, purchase.text)
    }

    for (const source of sources) {
      db.prepare(
        `INSERT INTO raid_chat_sources (raid_id, kind, occurred_at, text) VALUES (?, ?, ?, ?)`
      ).run(raidId, source.kind, isoOf(source.time), source.text)
    }

    recomputeTotals(db, raidId)

    session.raidId = raidId
    session.finalizedAt = atTime
    session.pendingAt = null
    session.settleText = null
    session.purchases = []

    return {
      action,
      raidId,
      reason: `${income} 金`,
      characterName: character.name,
      dungeonName,
      eventAt: atTime
    }
  }

  private insertExpense(
    raidId: number,
    purchase: { item: string; gold: number },
    time: number,
    characterKey: string,
    text?: string
  ): void {
    const db = this.options.getDb()
    if (!db) return
    const raidExists = db.prepare('SELECT 1 AS hit FROM raids WHERE id = ?').get(raidId)
    if (!raidExists) return
    const name = this.resolveCharacter(characterKey).name
    db.prepare(
      `INSERT INTO raid_accounts (
         raid_id, record_key, character_name, counterparty, direction, amount, kind, map_id, occurred_at
       ) VALUES (?, ?, ?, NULL, 'expense', ?, 'trade', NULL, ?)`
    ).run(raidId, `chat:buy:${time}:${purchase.item}`, name, purchase.gold, isoOf(time))
    if (text) {
      db.prepare(
        `INSERT INTO raid_chat_sources (raid_id, kind, occurred_at, text) VALUES (?, 'purchase', ?, ?)`
      ).run(raidId, isoOf(time), text)
    }
    recomputeTotals(db, raidId)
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

function isDirectWageCandidate(
  session: RaidSession,
  signal: Extract<ChatSignal, { kind: 'money-gain' }>
): boolean {
  if (session.dungeon === null) return false
  if (signal.rewardBundle) return false
  if (signal.cents < DIRECT_WAGE_MIN_CENTS) return false
  return signal.time - session.startedAt >= DIRECT_WAGE_MIN_ELAPSED_SECONDS
}

function newSession(time: number): RaidSession {
  return {
    startedAt: time,
    lastAt: time,
    dungeon: null,
    dungeonSource: null,
    purchases: [],
    pendingAt: null,
    settleText: null,
    pendingWait: SETTLE_WAIT_SECONDS,
    raidId: null,
    finalizedAt: null
  }
}

/** `chat:<角色 key>:<收口秒>`；同一场重算不新建，靠时间邻近 + hash 判定 */
export function contentHashOf(characterKey: string, time: number): string {
  return `chat:${characterKey}:${time}`
}

/**
 * 找"这可能是同一场"的既有账：content_hash 相等，或结束时间在 ±10 分钟内。
 *
 * 为什么还要时间窗：同一场可能被两个聊天库各读一遍（旧库 12-10 截止、新库接着写），
 * 两边收口时间可能差几秒；副本之间至少隔十几分钟，10 分钟窗口不会误并。
 */
export function findReusableRaid(
  db: Db,
  time: number,
  hash: string
): { id: number; locked: number; started_at: string } | undefined {
  const exact = db
    .prepare('SELECT id, totals_locked AS locked, started_at FROM raids WHERE content_hash = ? LIMIT 1')
    .get(hash) as { id: number; locked: number; started_at: string } | undefined
  if (exact) return exact

  // 用字符串区间比较（'YYYY-MM-DD HH:mm:ss' 可直接字典序比较），避开 SQLite 的时区换算坑
  const from = isoOf(time - SETTLE_REUSE_WINDOW_SECONDS)
  const to = isoOf(time + SETTLE_REUSE_WINDOW_SECONDS)
  return db
    .prepare(
      `SELECT id, totals_locked AS locked, started_at FROM raids
        WHERE source = 'auto'
          AND content_hash LIKE 'chat:%'
          AND ended_at BETWEEN ? AND ?
        ORDER BY ended_at DESC
        LIMIT 1`
    )
    .get(from, to) as { id: number; locked: number; started_at: string } | undefined
}

function upsertCharacter(db: Db, name: string, server: string, label: string): number {
  const now = isoOf(Math.floor(Date.now() / 1000))
  const guid = guidOfRoleDir(label)
  const linked = guid ? listCharactersForGuid(db, guid, label) : []
  const realLinked = linked.find((item) => !isPlaceholderCharacterName(item.name))
  const placeholderLinked = linked.find((item) => isPlaceholderCharacterName(item.name))

  const named = !isPlaceholderCharacterName(name)
    ? (db
        .prepare(
          "SELECT id, name, server, COALESCE(role_dir, '') AS roleDir FROM characters WHERE name = ? AND server = ?"
        )
        .get(name, server) as { id: number; name: string; server: string; roleDir: string } | undefined)
    : undefined

  // 同 guid 下已有真名角色：优先复用它，并把数字空壳并进去
  const target = realLinked ?? named
  if (target) {
    if (placeholderLinked && placeholderLinked.id !== target.id) {
      const placeholder = db
        .prepare("SELECT id, name, server, COALESCE(role_dir, '') AS roleDir FROM characters WHERE id = ?")
        .get(placeholderLinked.id) as
        | { id: number; name: string; server: string; roleDir: string }
        | undefined
      if (placeholder) {
        mergePlaceholderInto(db, placeholder, {
          id: target.id,
          name: target.name,
          server: target.server,
          roleDir: target.roleDir || label
        })
      }
    }
    if (label && target.roleDir !== label) {
      db.prepare('UPDATE characters SET role_dir = ?, updated_at = ? WHERE id = ?').run(
        label,
        now,
        target.id
      )
    }
    return target.id
  }

  if (placeholderLinked) {
    // 解析不出真名（仍是 guid 兜底）就沿用占位角色；解析出真名且无冲突时直接改名
    if (!isPlaceholderCharacterName(name)) {
      db.prepare(
        'UPDATE characters SET name = ?, server = ?, role_dir = ?, updated_at = ? WHERE id = ?'
      ).run(name, server, label || placeholderLinked.roleDir || null, now, placeholderLinked.id)
    }
    return placeholderLinked.id
  }

  if (named) {
    if (label && named.roleDir !== label) {
      db.prepare('UPDATE characters SET role_dir = ?, updated_at = ? WHERE id = ?').run(
        label,
        now,
        named.id
      )
    }
    return named.id
  }

  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, ?, NULL, 0, ?, ?, ?)`
    )
    .run(name, server, label || null, now, now)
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