import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { queryCharacters, queryStatistics } from '@main/services/ledger-query'

/**
 * 角色页与统计页的查询。
 *
 * 这两页最容易出的错不是算错数，而是「口径不一致」——列表里少算一场、统计里多算一场，
 * 两个数字都"看起来对"。所以用例都盯着同一件事：include_in_stats / excluded 有没有被尊重。
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-character-stats-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 上句柄偶发未释放，不影响断言
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 句柄没释放时删不掉，留在临时目录里也无妨
    }
  }
})

function addCharacter(db: Database.Database, name: string, server = '梦江南'): number {
  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, ?, NULL, 0, ?, '2026-01-01T00:00:00+08:00', '2026-01-01T00:00:00+08:00')`
    )
    .run(name, server, `${name}-dir`)
  return Number(info.lastInsertRowid)
}

interface RaidSeed {
  dungeon: string
  startedAt: string
  income?: number
  expense?: number
  includeInStats?: number
  status?: string
}

function addRaid(db: Database.Database, characterId: number, seed: RaidSeed): void {
  const income = seed.income ?? 0
  const expense = seed.expense ?? 0
  db.prepare(
    `INSERT INTO raids (
       character_id, dungeon_name, difficulty, started_at,
       include_in_stats, status, source, income_total, expense_total, net_total
     ) VALUES (?, ?, NULL, ?, ?, ?, 'auto', ?, ?, ?)`
  ).run(
    characterId,
    seed.dungeon,
    seed.startedAt,
    seed.includeInStats ?? 1,
    seed.status ?? 'draft',
    income,
    expense,
    income - expense
  )
}

describe('queryCharacters', () => {
  it('按角色聚合场次与收支，并带出最近一场副本', () => {
    const db = makeDb().db
    const su = addCharacter(db, '素霏')
    addCharacter(db, '叶无念')
    addRaid(db, su, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-12-09T21:47:14+08:00',
      income: 3000,
      expense: 1000
    })
    addRaid(db, su, {
      dungeon: '25人英雄洛阳之战',
      startedAt: '2026-12-09T20:15:51+08:00',
      income: 1000,
      expense: 2000
    })

    const rows = queryCharacters(db)
    expect(rows).toHaveLength(2)

    const target = rows.find((row) => row.name === '素霏')
    expect(target?.raidCount).toBe(2)
    expect(target?.incomeTotal).toBe(4000)
    expect(target?.expenseTotal).toBe(3000)
    expect(target?.netTotal).toBe(1000)
    expect(target?.lastDungeon).toBe('25人普通洛阳之战')

    const idle = rows.find((row) => row.name === '叶无念')
    expect(idle?.raidCount).toBe(0)
    expect(idle?.lastRaidAt).toBeNull()
    expect(idle?.lastDungeon).toBe('')
  })

  it('被排除的场次不进角色合计', () => {
    const db = makeDb().db
    const su = addCharacter(db, '素霏')
    addRaid(db, su, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-12-09T21:47:14+08:00',
      income: 500,
      expense: 100
    })
    addRaid(db, su, {
      dungeon: '无量宫',
      startedAt: '2026-12-08T21:00:00+08:00',
      income: 9000,
      expense: 9000,
      includeInStats: 0,
      status: 'excluded'
    })

    const [row] = queryCharacters(db)
    expect(row.raidCount).toBe(1)
    expect(row.incomeTotal).toBe(500)
    expect(row.lastDungeon).toBe('25人普通洛阳之战')
  })
})

describe('queryStatistics', () => {
  it('按副本、角色、月份分组，排除不计入统计的场次', () => {
    const db = makeDb().db
    const su = addCharacter(db, '素霏')
    addRaid(db, su, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-12-09T21:47:14+08:00',
      income: 3000,
      expense: 1000
    })
    addRaid(db, su, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-12-02T20:00:00+08:00',
      income: 1000,
      expense: 500
    })
    addRaid(db, su, {
      dungeon: '无量宫',
      startedAt: '2026-12-01T20:00:00+08:00',
      income: 900,
      expense: 900,
      includeInStats: 0,
      status: 'excluded'
    })

    const data = queryStatistics(db)
    expect(data.overview.raidCount).toBe(2)
    expect(data.overview.incomeTotal).toBe(4000)
    expect(data.overview.expenseTotal).toBe(1500)
    expect(data.overview.netTotal).toBe(2500)
    expect(data.overview.avgNet).toBe(1250)
    expect(data.overview.firstAt).toBe('2026-12-02T20:00:00+08:00')

    expect(data.byDungeon).toHaveLength(1)
    expect(data.byDungeon[0]).toMatchObject({
      label: '25人普通洛阳之战',
      raidCount: 2,
      netTotal: 2500
    })

    expect(data.byCharacter).toHaveLength(1)
    expect(data.byCharacter[0]).toMatchObject({ label: '素霏', raidCount: 2 })

    expect(data.byMonth.map((item) => item.label)).toEqual(['2026-12'])
    expect(data.byMonth[0].netTotal).toBe(2500)
  })

  it('空库返回全零，不抛异常', () => {
    const db = makeDb().db
    const data = queryStatistics(db)
    expect(data.overview).toMatchObject({
      raidCount: 0,
      incomeTotal: 0,
      expenseTotal: 0,
      netTotal: 0,
      avgNet: 0
    })
    expect(data.byDungeon).toEqual([])
    expect(data.byCharacter).toEqual([])
    expect(data.byMonth).toEqual([])
  })
})

describe('queryStatistics 区间', () => {
  function seedTwoMonths(): Database.Database {
    const db = makeDb().db
    const su = addCharacter(db, '素霏')
    addRaid(db, su, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-12-09T21:47:14+08:00',
      income: 3000,
      expense: 1000
    })
    addRaid(db, su, {
      dungeon: '25人英雄洛阳之战',
      startedAt: '2026-11-20T20:00:00+08:00',
      income: 5000,
      expense: 0
    })
    return db
  }

  it('只统计区间内的场次，三组分组同步收窄', () => {
    const db = seedTwoMonths()
    const data = queryStatistics(db, {
      from: '2026-12-01T00:00:00+08:00',
      to: '2026-12-31T23:59:59+08:00'
    })

    expect(data.overview.raidCount).toBe(1)
    expect(data.overview.incomeTotal).toBe(3000)
    expect(data.overview.netTotal).toBe(2000)
    expect(data.byDungeon.map((item) => item.label)).toEqual(['25人普通洛阳之战'])
    expect(data.byCharacter[0]).toMatchObject({ label: '素霏', raidCount: 1 })
    expect(data.byMonth.map((item) => item.label)).toEqual(['2026-12'])
  })

  it('区间边界那一秒算在区间内', () => {
    const db = makeDb().db
    const su = addCharacter(db, '素霏')
    addRaid(db, su, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-11-30T23:59:59+08:00',
      income: 100
    })

    const data = queryStatistics(db, {
      from: '2026-11-01T00:00:00+08:00',
      to: '2026-11-30T23:59:59+08:00'
    })
    expect(data.overview.raidCount).toBe(1)
  })

  it('区间内没有场次时返回全零，不出现 NaN', () => {
    const db = seedTwoMonths()
    const data = queryStatistics(db, {
      from: '2026-10-01T00:00:00+08:00',
      to: '2026-10-31T23:59:59+08:00'
    })

    expect(data.overview).toMatchObject({
      raidCount: 0,
      incomeTotal: 0,
      expenseTotal: 0,
      netTotal: 0,
      avgNet: 0,
      firstAt: null,
      lastAt: null
    })
    expect(data.byDungeon).toEqual([])
    expect(data.byCharacter).toEqual([])
    expect(data.byMonth).toEqual([])
  })

  it('区间内被排除的场次不计入合计', () => {
    const db = makeDb().db
    const su = addCharacter(db, '素霏')
    addRaid(db, su, {
      dungeon: '无量宫',
      startedAt: '2026-12-03T20:00:00+08:00',
      income: 900,
      includeInStats: 0,
      status: 'excluded'
    })

    const data = queryStatistics(db, {
      from: '2026-12-01T00:00:00+08:00',
      to: '2026-12-31T23:59:59+08:00'
    })
    expect(data.overview.raidCount).toBe(0)
    expect(data.byCharacter).toEqual([])
  })
})
