import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { recomputeTotals } from '@main/services/ledger-store'
import { adjustRaidTotals, listRecentEdits, undoEdit } from '@main/services/ledger-edit'

/**
 * 行内改账的四条底线：
 *   1. 改完三个数必须自洽（净额 = 收入 - 支出）
 *   2. 改过的数不能被自动重算盖掉
 *   3. 撤销要把数原样还回去，不是重算一遍
 *   4. 非法值一个都不许落库
 */

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-adjust-'))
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

interface SeedOptions {
  income?: number
  expense?: number
  status?: 'draft' | 'confirmed' | 'excluded'
}

function seedRaid(db: DatabaseHandle, options: SeedOptions = {}): number {
  const { income = 2000, expense = 500, status = 'draft' } = options

  const character = db.db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES ('素霏', '双梦', NULL, 0, 'x/素霏', datetime('now'), datetime('now'))`
    )
    .run()

  const raid = db.db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         player_count, player_count_confirmed, include_in_stats,
         status, source, source_file, content_hash,
         income_total, expense_total, net_total, created_at, updated_at
       ) VALUES (?, '25人英雄洛阳之战', '英雄', '2026-12-07T20:43:37+08:00', NULL,
         25, 0, 1, ?, 'auto', 'x.jx3dat', NULL,
         ?, ?, ?, datetime('now'), datetime('now'))`
    )
    .run(Number(character.lastInsertRowid), status, income, expense, income - expense)

  return Number(raid.lastInsertRowid)
}

function readRaid(db: DatabaseHandle, raidId: number): {
  income: number
  expense: number
  net: number
  status: string
  locked: number
} {
  return db.db
    .prepare(
      `SELECT income_total AS income, expense_total AS expense, net_total AS net,
              status, totals_locked AS locked
       FROM raids WHERE id = ?`
    )
    .get(raidId) as { income: number; expense: number; net: number; status: string; locked: number }
}

describe('adjustRaidTotals', () => {
  it('改收入：三个数一起变，状态置 confirmed 并上锁', () => {
    const db = makeDb()
    const raidId = seedRaid(db, { income: 2000, expense: 500 })

    const result = adjustRaidTotals(db.db, raidId, 'income', 2100)
    expect(result.ok).toBe(true)

    expect(readRaid(db, raidId)).toEqual({
      income: 2100,
      expense: 500,
      net: 1600,
      status: 'confirmed',
      locked: 1
    })

    const logs = db.db
      .prepare("SELECT COUNT(*) AS n FROM edit_logs WHERE target_table = 'raids'")
      .get() as { n: number }
    expect(logs.n).toBe(1)
  })

  it('改完再重算：手改的数不会被明细盖回去', () => {
    const db = makeDb()
    const raidId = seedRaid(db, { income: 2000, expense: 500 })
    adjustRaidTotals(db.db, raidId, 'income', 2100)

    // 明细是空的，重算本会把两个数都压成 0
    recomputeTotals(db.db, raidId)

    expect(readRaid(db, raidId).income).toBe(2100)
    expect(readRaid(db, raidId).net).toBe(1600)
  })

  it('撤销：数值回到改之前，记录标为已撤销', () => {
    const db = makeDb()
    const raidId = seedRaid(db, { income: 2000, expense: 500 })
    const result = adjustRaidTotals(db.db, raidId, 'income', 2100)
    if (!result.ok) throw new Error('前置操作应当成功')

    const undone = undoEdit(db.db, result.logId)
    expect(undone.ok).toBe(true)

    expect(readRaid(db, raidId)).toEqual({
      income: 2000,
      expense: 500,
      net: 1500,
      status: 'draft',
      locked: 0
    })

    const entries = listRecentEdits(db.db)
    expect(entries).toHaveLength(1)
    expect(entries[0].op).toBe('adjust')
    expect(entries[0].undone).toBe(true)
  })

  it('负数、空、NaN、超大值一律拒绝，库不变', () => {
    const db = makeDb()
    const raidId = seedRaid(db, { income: 2000, expense: 500 })
    const before = readRaid(db, raidId)

    for (const bad of [-100, Number.NaN, Number.POSITIVE_INFINITY, 1e12]) {
      const result = adjustRaidTotals(db.db, raidId, 'income', bad)
      expect(result.ok).toBe(false)
    }

    expect(readRaid(db, raidId)).toEqual(before)
    const logs = db.db.prepare('SELECT COUNT(*) AS n FROM edit_logs').get() as { n: number }
    expect(logs.n).toBe(0)
  })

  it('已排除的场次不改', () => {
    const db = makeDb()
    const raidId = seedRaid(db, { status: 'excluded' })

    const result = adjustRaidTotals(db.db, raidId, 'expense', 100)
    expect(result.ok).toBe(false)
    expect(readRaid(db, raidId).expense).toBe(500)
  })

  it('金额没变就明说，不写一条空记录', () => {
    const db = makeDb()
    const raidId = seedRaid(db, { income: 2000 })

    const result = adjustRaidTotals(db.db, raidId, 'income', 2000)
    expect(result).toEqual({ ok: false, reason: '金额没有变化' })
    const logs = db.db.prepare('SELECT COUNT(*) AS n FROM edit_logs').get() as { n: number }
    expect(logs.n).toBe(0)
  })

  it('场次不存在时给失败结果，不抛', () => {
    const db = makeDb()
    const result = adjustRaidTotals(db.db, 9999, 'income', 100)
    expect(result.ok).toBe(false)
  })
})
