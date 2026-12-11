import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { queryStatistics } from '@main/services/ledger-query'

/**
 * 三类图表的数据源证明（E03-S2）。
 *
 * 折线的每个点来自 `byMonthByCharacter`，排行榜来自 `byDungeon` / `byCharacter`。
 * 这几条断言要保证：折线按月加起来 = 合计卡；某个角色逐月加起来 = 角色对比里的数。
 * 一旦谁多算或少算一场，图上不会报错，只会静静地画错——所以这里逐项对账。
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-charts-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle.db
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
      // 删不掉就留在临时目录
    }
  }
})

function addCharacter(db: Database.Database, name: string): number {
  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, '梦江南', NULL, 0, ?, '2026-01-01T00:00:00+08:00', '2026-01-01T00:00:00+08:00')`
    )
    .run(name, `${name}-dir`)
  return Number(info.lastInsertRowid)
}

function addRaid(
  db: Database.Database,
  characterId: number,
  seed: {
    dungeon: string
    startedAt: string
    income: number
    expense: number
    includeInStats?: number
    status?: string
  }
): void {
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
    seed.income,
    seed.expense,
    seed.income - seed.expense
  )
}

/** 两个角色、三个月、含一场被排除的账 */
function seed(db: Database.Database): { su: number; ye: number } {
  const su = addCharacter(db, '素霏')
  const ye = addCharacter(db, '叶无念')

  addRaid(db, su, {
    dungeon: '25人普通洛阳之战',
    startedAt: '2026-10-05T21:00:00+08:00',
    income: 3000,
    expense: 500
  })
  addRaid(db, su, {
    dungeon: '25人英雄洛阳之战',
    startedAt: '2026-11-30T23:59:59+08:00',
    income: 2000,
    expense: 0
  })
  addRaid(db, su, {
    dungeon: '25人英雄洛阳之战',
    startedAt: '2026-12-01T21:00:00+08:00',
    income: 4000,
    expense: 1000
  })
  addRaid(db, ye, {
    dungeon: '10人普通无量宫',
    startedAt: '2026-11-15T20:00:00+08:00',
    income: 1500,
    expense: 2000
  })
  addRaid(db, ye, {
    dungeon: '25人普通洛阳之战',
    startedAt: '2026-12-10T20:00:00+08:00',
    income: 9000,
    expense: 0,
    includeInStats: 0,
    status: 'excluded'
  })

  return { su, ye }
}

describe('图表数据源', () => {
  it('折线逐月相加等于合计卡，与 byMonth 一致', () => {
    const db = makeDb()
    seed(db)

    const stats = queryStatistics(db, {})
    const perMonth = new Map<string, number>()
    for (const row of stats.byMonthByCharacter) {
      perMonth.set(row.label, (perMonth.get(row.label) ?? 0) + row.netTotal)
    }

    const byMonth = new Map(stats.byMonth.map((row) => [row.label, row.netTotal]))
    expect([...perMonth.keys()].sort()).toEqual([...byMonth.keys()].sort())
    for (const [label, net] of byMonth) {
      expect(perMonth.get(label)).toBeCloseTo(net, 2)
    }

    const total = [...perMonth.values()].reduce((acc, value) => acc + value, 0)
    expect(total).toBeCloseTo(stats.overview.netTotal, 2)
  })

  it('单个角色逐月相加等于角色对比里的净额', () => {
    const db = makeDb()
    seed(db)

    const stats = queryStatistics(db, {})
    for (const bucket of stats.byCharacter) {
      const sum = stats.byMonthByCharacter
        .filter((row) => row.character === bucket.label)
        .reduce((acc, row) => acc + row.netTotal, 0)
      expect(sum).toBeCloseTo(bucket.netTotal, 2)
    }
  })

  it('被排除的场次不进月×角色，也不进任何排行', () => {
    const db = makeDb()
    seed(db)

    const stats = queryStatistics(db, {})
    const ye = stats.byMonthByCharacter.filter((row) => row.character === '叶无念')

    // 12 月那场 9000 是 excluded，叶无念 12 月不该有这一行
    expect(ye.some((row) => row.label === '2026-12')).toBe(false)
    expect(stats.byDungeon.every((row) => row.raidCount > 0)).toBe(true)
    expect(stats.overview.raidCount).toBe(4)
  })

  it('月末最后一秒算在本月，跨零点不挪月', () => {
    const db = makeDb()
    seed(db)

    const stats = queryStatistics(db, {})
    const nov = stats.byMonthByCharacter.find(
      (row) => row.label === '2026-11' && row.character === '素霏'
    )
    expect(nov?.raidCount).toBe(1)
    expect(nov?.netTotal).toBeCloseTo(2000, 2)
  })

  it('按角色筛选区间后，月×角色只剩该角色', () => {
    const db = makeDb()
    seed(db)

    const stats = queryStatistics(db, {
      from: '2026-12-01T00:00:00+08:00',
      to: '2026-12-31T23:59:59+08:00'
    })
    expect(stats.byMonthByCharacter.map((row) => row.character)).toEqual(['素霏'])
    expect(stats.byMonthByCharacter[0].netTotal).toBeCloseTo(3000, 2)
  })

  it('空区间返回空数组，不抛异常', () => {
    const db = makeDb()
    seed(db)

    const stats = queryStatistics(db, {
      from: '2025-01-01T00:00:00+08:00',
      to: '2025-01-31T23:59:59+08:00'
    })
    expect(stats.byMonthByCharacter).toEqual([])
    expect(stats.byMonth).toEqual([])
    expect(stats.byDungeon).toEqual([])
    expect(stats.byCharacter).toEqual([])
    expect(stats.overview.raidCount).toBe(0)
  })
})
