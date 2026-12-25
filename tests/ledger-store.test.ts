import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import {
  createManualRaid,
  getLedgerSummary,
  getTodaySummary,
  listRaids,
  recomputeTotals
} from '@main/services/ledger-store'

/**
 * 写入与汇总层的测试全部用真实 SQLite 临时库 + 真实迁移文件。
 * 要证的是：人工补录金额被锁住、手动明细重算口径不被 System 污染、列表与汇总口径一致。
 */

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-store-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), REAL_MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 上句柄偶发未释放，不影响断言结论
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function count(db: DatabaseHandle, sql: string): number {
  const row = db.db.prepare(sql).get() as { count: number }
  return row.count
}

function manual(
  overrides: Partial<Parameters<typeof createManualRaid>[1]> = {}
): Parameters<typeof createManualRaid>[1] {
  return {
    characterName: '素霏',
    server: '梦江南',
    school: '冰心诀',
    dungeonName: '25人英雄洛阳之战',
    startedAt: '2026-12-25T20:43:37+08:00',
    income: 1200,
    expense: 300,
    note: '',
    ...overrides
  }
}

/** 直接插一场可重算的账（不带 locked），用于测试明细汇总 */
function insertAutoRaid(
  db: DatabaseHandle,
  characterName: string,
  startedAt: string,
  dungeon = '25人英雄洛阳之战'
): number {
  const existing = db.db
    .prepare('SELECT id FROM characters WHERE name = ?')
    .get(characterName) as { id: number } | undefined
  const characterId =
    existing?.id ??
    Number(
      db.db
        .prepare(
          `INSERT INTO characters (name, server, school, school_confirmed, created_at, updated_at)
           VALUES (?, '梦江南', '', 0, datetime('now'), datetime('now'))`
        )
        .run(characterName).lastInsertRowid
    )
  const info = db.db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         player_count, player_count_confirmed, include_in_stats,
         status, source, source_file, content_hash,
         income_total, expense_total, net_total, created_at, updated_at
       ) VALUES (?, ?, '英雄', ?, NULL, 25, 0, 1, 'draft', 'auto', 'chat.db', NULL,
         0, 0, 0, datetime('now'), datetime('now'))`
    )
    .run(characterId, dungeon, startedAt)
  return Number(info.lastInsertRowid)
}

function addAccount(
  db: DatabaseHandle,
  raidId: number,
  amount: number,
  direction: 'income' | 'expense',
  kind: 'salary' | 'trade' | 'system'
): void {
  db.db
    .prepare(
      `INSERT INTO raid_accounts (raid_id, character_name, direction, amount, kind)
       VALUES (?, '素霏', ?, ?, ?)`
    )
    .run(raidId, direction, amount, kind)
}

describe('createManualRaid · 人工补录', () => {
  it('写入角色与账目，金额直接落库并锁住', () => {
    const db = makeDb()
    const outcome = createManualRaid(db.db, manual())
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return

    expect(count(db, 'SELECT COUNT(*) AS count FROM raids')).toBe(1)
    expect(count(db, 'SELECT COUNT(*) AS count FROM characters')).toBe(1)

    const raid = db.db.prepare('SELECT * FROM raids').get() as Record<string, unknown>
    expect(raid.dungeon_name).toBe('25人英雄洛阳之战')
    expect(raid.difficulty).toBe('英雄')
    expect(raid.status).toBe('confirmed')
    expect(raid.source).toBe('manual')
    expect(raid.income_total).toBe(1200)
    expect(raid.expense_total).toBe(300)
    expect(raid.net_total).toBe(900)
    expect(raid.totals_locked).toBe(1)
  })

  it('同一角色再记一笔不产生第二个角色行', () => {
    const db = makeDb()
    createManualRaid(db.db, manual())
    createManualRaid(db.db, manual({ dungeonName: '冷龙峰', startedAt: '2026-12-26T20:00:00+08:00' }))

    expect(count(db, 'SELECT COUNT(*) AS count FROM characters')).toBe(1)
    expect(count(db, 'SELECT COUNT(*) AS count FROM raids')).toBe(2)
  })

  it('5 人本照收，但标成 excluded 且备注写入「5 人本」', () => {
    const db = makeDb()
    const outcome = createManualRaid(db.db, manual({ dungeonName: '无量宫' }))
    expect(outcome.ok).toBe(true)

    const raid = db.db.prepare('SELECT * FROM raids').get() as Record<string, unknown>
    expect(raid.include_in_stats).toBe(0)
    expect(raid.status).toBe('excluded')
    expect(String(raid.note)).toContain('5 人本')
  })

  it('非法输入直接拒绝，不写任何行', () => {
    const db = makeDb()
    expect(createManualRaid(db.db, manual({ characterName: '  ' })).ok).toBe(false)
    expect(createManualRaid(db.db, manual({ dungeonName: '' })).ok).toBe(false)
    expect(createManualRaid(db.db, manual({ income: -1 })).ok).toBe(false)
    expect(createManualRaid(db.db, manual({ income: 0, expense: 0 })).ok).toBe(false)
    expect(createManualRaid(db.db, manual({ startedAt: '不是日期' })).ok).toBe(false)
    expect(count(db, 'SELECT COUNT(*) AS count FROM raids')).toBe(0)
  })
})

describe('recomputeTotals · 明细汇总', () => {
  it('System 收支不进 income/expense，只汇总普通收支', () => {
    const db = makeDb()
    const raidId = insertAutoRaid(db, '素霏', '2026-12-25T20:00:00+08:00')
    addAccount(db, raidId, 1200, 'income', 'salary')
    addAccount(db, raidId, 500, 'expense', 'trade')
    addAccount(db, raidId, 9999, 'income', 'system')

    recomputeTotals(db.db, raidId)

    const raid = db.db.prepare('SELECT * FROM raids WHERE id = ?').get(raidId) as Record<string, unknown>
    expect(raid.income_total).toBe(1200)
    expect(raid.expense_total).toBe(500)
    expect(raid.net_total).toBe(700)
  })

  it('人工定过的金额锁住后，重算不会覆盖', () => {
    const db = makeDb()
    const outcome = createManualRaid(db.db, manual())
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    addAccount(db, outcome.raidId, 99999, 'income', 'salary')

    recomputeTotals(db.db, outcome.raidId)

    const raid = db.db
      .prepare('SELECT income_total FROM raids WHERE id = ?')
      .get(outcome.raidId) as { income_total: number }
    expect(raid.income_total).toBe(1200)
  })
})

describe('列表与汇总口径', () => {
  it('excluded 的场次不计入汇总，但仍出现在列表里', () => {
    const db = makeDb()
    const outcome = createManualRaid(db.db, manual())
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    db.db.prepare("UPDATE raids SET status = 'excluded' WHERE id = ?").run(outcome.raidId)

    const summary = getLedgerSummary(db.db)
    expect(summary.raidCount).toBe(0)
    expect(summary.incomeTotal).toBe(0)
    expect(listRaids(db.db)).toHaveLength(1)
  })

  it('列表把角色与心法 join 出来，时间倒序', () => {
    const db = makeDb()
    createManualRaid(db.db, manual({ startedAt: '2026-12-25T20:00:00+08:00' }))
    createManualRaid(
      db.db,
      manual({ dungeonName: '冷龙峰', startedAt: '2026-12-26T21:00:00+08:00' })
    )

    const rows = listRaids(db.db)
    expect(rows).toHaveLength(2)
    expect(rows[0].dungeon).toBe('冷龙峰')
    expect(rows[0].character).toBe('素霏')
    expect(rows[0].server).toBe('梦江南')
    expect(rows[0].xinfa).toBe('冰心诀')
  })

  it('未锁定场次按明细汇总，排除场次不进总汇总', () => {
    const db = makeDb()
    const raidId = insertAutoRaid(db, '素霏', '2026-12-25T20:00:00+08:00')
    addAccount(db, raidId, 1200, 'income', 'salary')
    addAccount(db, raidId, 500, 'expense', 'trade')
    recomputeTotals(db.db, raidId)

    expect(getLedgerSummary(db.db)).toMatchObject({
      raidCount: 1,
      incomeTotal: 1200,
      expenseTotal: 500,
      netTotal: 700
    })

    db.db.prepare("UPDATE raids SET status = 'excluded' WHERE id = ?").run(raidId)
    expect(getLedgerSummary(db.db).raidCount).toBe(0)
  })
})

describe('getTodaySummary', () => {
  /** 12-09 00:00 (UTC+8) 的 UTC 表示，托盘那边就是这么算日期边界的 */
  const DAY_START = '2026-12-08T16:00:00.000Z'

  function setStartedAt(db: DatabaseHandle, id: number, startedAt: string): void {
    db.db.prepare('UPDATE raids SET started_at = ? WHERE id = ?').run(startedAt, id)
  }

  it('只算今天且未排除的场次', () => {
    const db = makeDb()
    const today = createManualRaid(db.db, manual())
    const yesterday = createManualRaid(
      db.db,
      manual({ startedAt: '2026-12-08T10:00:00+08:00', dungeonName: '冷龙峰' })
    )
    expect(today.ok && yesterday.ok).toBe(true)
    if (!today.ok || !yesterday.ok) return

    setStartedAt(db, today.raidId, '2026-12-09T07:00:00+08:00')
    setStartedAt(db, yesterday.raidId, '2026-12-08T10:00:00+08:00')

    const summary = getTodaySummary(db.db, DAY_START)
    expect(summary.raidCount).toBe(1)
    expect(summary.netTotal).toBe(900)
  })

  it('带 Z 的 ISO 与带 +08:00 的能落在同一个比较口径里', () => {
    const db = makeDb()
    const outcome = createManualRaid(db.db, manual())
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    setStartedAt(db, outcome.raidId, '2026-12-09T05:00:00.000Z')

    expect(getTodaySummary(db.db, DAY_START).raidCount).toBe(1)
  })

  it('5 人本（include_in_stats=0）不进今日汇总：与统计页同一口径', () => {
    const db = makeDb()
    const outcome = createManualRaid(db.db, manual({ dungeonName: '无量宫' }))
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    setStartedAt(db, outcome.raidId, '2026-12-09T07:00:00+08:00')

    const summary = getTodaySummary(db.db, DAY_START)
    expect(summary.raidCount).toBe(0)
    expect(summary.netTotal).toBe(0)
  })

  it('excluded 的场次不计入，今天没有场次时返回 0', () => {
    const db = makeDb()
    const outcome = createManualRaid(db.db, manual())
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    setStartedAt(db, outcome.raidId, '2026-12-09T07:00:00+08:00')
    expect(getTodaySummary(db.db, DAY_START).raidCount).toBe(1)

    db.db.prepare("UPDATE raids SET status = 'excluded'").run()
    const summary = getTodaySummary(db.db, DAY_START)
    expect(summary.raidCount).toBe(0)
    expect(summary.netTotal).toBe(0)
  })
})