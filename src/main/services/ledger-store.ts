import type Database from 'better-sqlite3'
import type { LedgerRowData, LedgerSummary, ManualRaidInput, ManualRaidResult } from '@shared/types'
import { countsInStats, parseDungeonScale, SCALE_EXCLUDED_NOTE } from '@shared/dungeon-scale'
import { COUNTED_RAID_SQL, STAT_TOTALS_SQL, timeWhere } from '@main/services/query-scope'

/**
 * 账本写入与汇总层。
 *
 * 自动记账由 `chatlog-ledger` 写入场次与收支明细；这里保留：
 * - 人工记一笔
 * - 收支汇总重算
 * - 账本列表 / 汇总 / 今日汇总
 */

type Db = Database.Database

function nowIso(): string {
  return new Date().toISOString()
}

/** 副本名里常见的难度后缀；识别不到就留空 */
function inferDifficulty(dungeonName: string): string | null {
  if (dungeonName.includes('挑战')) return '挑战'
  if (dungeonName.includes('英雄')) return '英雄'
  if (dungeonName.includes('普通')) return '普通'
  return null
}

function upsertCharacterRow(db: Db, name: string, server: string, label: string): number {
  const existing = db
    .prepare('SELECT id FROM characters WHERE name = ? AND server = ?')
    .get(name, server) as { id: number } | undefined
  if (existing) {
    // 人工记账没有角色目录，空 label 不能把已经绑好的 role_dir 抹掉
    if (label) {
      db.prepare('UPDATE characters SET role_dir = ?, updated_at = ? WHERE id = ?').run(
        label,
        nowIso(),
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
    .run(name, server, label || null, nowIso(), nowIso())
  return Number(info.lastInsertRowid)
}

/** 备注可能有两层含义（为什么不计入统计 / 为什么手工补录），都要留下 */
function buildNote(extra: string | null | undefined, includeInStats: number): string | null {
  const parts = [extra, includeInStats === 1 ? null : SCALE_EXCLUDED_NOTE].filter(
    (part): part is string => Boolean(part)
  )
  return parts.length > 0 ? parts.join('；') : null
}

/**
 * 人工记一笔。
 *
 * 补录只有总额，没有能对账的明细行，所以金额直接落在 `raids` 上并置
 * `totals_locked`，后续任何重算都不许覆盖它。
 */
export function createManualRaid(db: Db, input: ManualRaidInput): ManualRaidResult {
  const name = input.characterName.trim()
  if (!name) return { ok: false, reason: '角色名不能为空' }

  const dungeon = input.dungeonName.trim()
  if (!dungeon) return { ok: false, reason: '副本名不能为空' }

  const income = Number(input.income)
  const expense = Number(input.expense)
  if (!Number.isFinite(income) || !Number.isFinite(expense)) {
    return { ok: false, reason: '金额必须是不小于 0 的数字' }
  }
  if (income < 0 || expense < 0) return { ok: false, reason: '金额不能为负' }
  if (income === 0 && expense === 0) return { ok: false, reason: '收入和支出至少填一项' }

  const startedMs = Date.parse(input.startedAt)
  if (Number.isNaN(startedMs)) return { ok: false, reason: '日期不合法' }
  const startedAt = new Date(startedMs).toISOString()

  const characterId = upsertCharacterRow(db, name, input.server.trim() || '未知', '')
  const school = input.school.trim()
  if (school) {
    db.prepare('UPDATE characters SET school = ?, updated_at = ? WHERE id = ?').run(
      school,
      nowIso(),
      characterId
    )
  }

  // 5 人本照收，但按既有口径标成不计入统计
  const includeInStats = countsInStats(parseDungeonScale(dungeon)) ? 1 : 0
  const now = nowIso()
  const info = db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         player_count, player_count_confirmed, include_in_stats,
         status, source, source_file, content_hash,
         income_total, expense_total, net_total, note, totals_locked, created_at, updated_at
       ) VALUES (?, ?, ?, ?, NULL, NULL, 0, ?, ?, 'manual', NULL, NULL, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      characterId,
      dungeon,
      inferDifficulty(dungeon),
      startedAt,
      includeInStats,
      includeInStats === 1 ? 'confirmed' : 'excluded',
      income,
      expense,
      income - expense,
      buildNote(input.note, includeInStats),
      now,
      now
    )

  return { ok: true, raidId: Number(info.lastInsertRowid) }
}

/** 汇总口径：只算非 System 的收支，System 单列，不并入总收入/总支出 */
export function recomputeTotals(db: Db, raidId: number): void {
  // 人工定过的金额优先：这里一旦重写，用户刚改的数字会被下一次重算悄悄覆盖
  const locked = db.prepare('SELECT totals_locked AS locked FROM raids WHERE id = ?').get(raidId) as
    | { locked: number }
    | undefined
  if (locked?.locked === 1) return

  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN direction = 'income' THEN amount END), 0) AS income,
         COALESCE(SUM(CASE WHEN direction = 'expense' THEN amount END), 0) AS expense
       FROM raid_accounts
       WHERE raid_id = ? AND kind != 'system'`
    )
    .get(raidId) as { income: number; expense: number }

  db.prepare(
    'UPDATE raids SET income_total = ?, expense_total = ?, net_total = ?, updated_at = ? WHERE id = ?'
  ).run(row.income, row.expense, row.income - row.expense, nowIso(), raidId)
}

/** 账本列表：默认最近 500 条 */
export function listRaids(db: Db, limit = 500): LedgerRowData[] {
  return db
    .prepare(
      `SELECT r.id AS id,
              c.name AS character,
              c.server AS server,
              COALESCE(c.school, '') AS xinfa,
              r.dungeon_name AS dungeon,
              COALESCE(r.difficulty, '') AS difficulty,
              COALESCE(r.player_count, 0) AS "playerCount",
              r.income_total AS income,
              r.expense_total AS expense,
              r.net_total AS net,
              r.started_at AS "startedAt",
              r.status AS status,
              r.source AS source
       FROM raids r
       JOIN characters c ON c.id = r.character_id
       ORDER BY r.started_at DESC, r.id DESC
       LIMIT ?`
    )
    .all(limit) as LedgerRowData[]
}

/** 汇总与统计同一口径：5 人本、已排除的场次都不算 */
export function getLedgerSummary(db: Db): LedgerSummary {
  return db
    .prepare(
      `SELECT ${STAT_TOTALS_SQL}
       FROM raids r
       WHERE ${COUNTED_RAID_SQL}`
    )
    .get() as LedgerSummary
}

export interface TodaySummary {
  raidCount: number
  /** 今日净收益：收入 - 支出，System 收支本来就没进这两项 */
  netTotal: number
}

/**
 * 今日汇总，托盘菜单用。
 *
 * `started_at` 在库里同时存在两种格式：ISO 带时区和 `...Z`。直接比字符串会
 * 把时区不同的行排错位，所以走 `timeWhere` 里的 `datetime()` 归一。
 * 日期边界由调用方按本地时区算好传进来。
 */
export function getTodaySummary(db: Db, dayStartIso: string): TodaySummary {
  const time = timeWhere({ from: dayStartIso })
  const row = db
    .prepare(
      `SELECT ${STAT_TOTALS_SQL}
       FROM raids r
       WHERE ${COUNTED_RAID_SQL} AND ${time.sql}`
    )
    .get(...time.params) as TodaySummary & { incomeTotal: number; expenseTotal: number }
  return { raidCount: row.raidCount, netTotal: row.netTotal }
}