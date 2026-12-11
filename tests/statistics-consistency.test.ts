import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { queryRaids, queryStatistics } from '@main/services/ledger-query'

/**
 * INV-5 的机器证明：统计页与账本列表在「同一区间 + 只算计入统计」下必须逐项相等。
 *
 * 这两页各写一段 SQL 时，错误永远是静默的——数字看着像真的，只是差了那么几场。
 * 所以这里不构造「刚好对上」的单个用例，而是随手造一批跨月、跨角色、
 * 含被排除场次的数据，逐项比对两边。
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-stats-consistency-'))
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

/** 跨两个角色、三个月份、含被排除场次的一批数据 */
function seed(db: Database.Database): void {
  const su = addCharacter(db, '素霏')
  const ye = addCharacter(db, '叶无念')

  addRaid(db, su, {
    dungeon: '25人普通洛阳之战',
    startedAt: '2026-12-09T21:47:14+08:00',
    income: 10162,
    expense: 2000
  })
  addRaid(db, su, {
    dungeon: '25人英雄洛阳之战',
    startedAt: '2026-12-01T00:00:00+08:00',
    income: 23872,
    expense: 0
  })
  addRaid(db, su, {
    dungeon: '25人普通洛阳之战',
    startedAt: '2026-11-30T23:59:59+08:00',
    income: 9237,
    expense: 100
  })
  addRaid(db, ye, {
    dungeon: '10人普通无量宫',
    startedAt: '2026-11-15T20:00:00+08:00',
    income: 1360,
    expense: 1700
  })
  addRaid(db, ye, {
    dungeon: '25人英雄洛阳之战',
    startedAt: '2026-12-20T23:30:00+08:00',
    income: 5000,
    expense: 0,
    includeInStats: 0,
    status: 'excluded'
  })
  addRaid(db, ye, {
    dungeon: '25人普通洛阳之战',
    startedAt: '2026-12-25T23:59:59.900Z',
    income: 777,
    expense: 0
  })
}

describe('统计与账本同口径', () => {
  const ranges: Array<{ name: string; from?: string; to?: string }> = [
    { name: '全区间' },
    { name: '本月（12 月）', from: '2026-12-01T00:00:00+08:00', to: '2026-12-31T23:59:59+08:00' },
    { name: '上月（11 月）', from: '2026-11-01T00:00:00+08:00', to: '2026-11-30T23:59:59+08:00' },
    { name: '只有下界', from: '2026-12-01T00:00:00+08:00' },
    { name: '只有上界', to: '2026-11-30T23:59:59+08:00' },
    { name: '空区间', from: '2026-01-01T00:00:00+08:00', to: '2026-01-31T23:59:59+08:00' }
  ]

  for (const range of ranges) {
    it(`${range.name}：合计卡与账本聚合逐项相等`, () => {
      const db = makeDb()
      seed(db)

      const stats = queryStatistics(db, { from: range.from, to: range.to })
      const page = queryRaids(db, {
        from: range.from,
        to: range.to,
        stats: 'included',
        pageSize: 200
      })

      expect(stats.overview.raidCount).toBe(page.aggregates.count)
      expect(stats.overview.incomeTotal).toBe(page.aggregates.incomeTotal)
      expect(stats.overview.expenseTotal).toBe(page.aggregates.expenseTotal)
      expect(stats.overview.netTotal).toBe(page.aggregates.netTotal)

      // 分组之和也要等于合计，否则「合计对、排行错」这类问题会漏过去
      const sumOf = (buckets: typeof stats.byCharacter): number =>
        buckets.reduce((acc, item) => acc + item.netTotal, 0)
      expect(sumOf(stats.byCharacter)).toBe(page.aggregates.netTotal)
      expect(sumOf(stats.byDungeon)).toBe(page.aggregates.netTotal)
    })
  }

  it('按角色下钻时，该角色合计等于账本筛该角色的聚合', () => {
    const db = makeDb()
    seed(db)

    const stats = queryStatistics(db, {
      from: '2026-12-01T00:00:00+08:00',
      to: '2026-12-31T23:59:59+08:00'
    })
    const su = stats.byCharacter.find((item) => item.label === '素霏')
    expect(su).toBeDefined()

    const page = queryRaids(db, {
      character: '素霏',
      from: '2026-12-01T00:00:00+08:00',
      to: '2026-12-31T23:59:59+08:00',
      stats: 'included'
    })

    expect(page.aggregates.count).toBe(su?.raidCount)
    expect(page.aggregates.netTotal).toBe(su?.netTotal)
  })

  it('计入统计标记与状态脱钩时，两边都按口径排除', () => {
    const db = makeDb()
    const su = addCharacter(db, '素霏')

    // 现实中这两个字段目前总是同进同退；万一哪天脱钩，也不能一边算一边不算
    addRaid(db, su, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-12-05T21:00:00+08:00',
      income: 4000,
      expense: 0,
      includeInStats: 0,
      status: 'draft'
    })
    addRaid(db, su, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-12-06T21:00:00+08:00',
      income: 1000,
      expense: 0
    })

    const stats = queryStatistics(db, {})
    const page = queryRaids(db, { stats: 'included', pageSize: 200 })

    expect(stats.overview.raidCount).toBe(1)
    expect(stats.overview.netTotal).toBe(1000)
    expect(page.aggregates.count).toBe(1)
    expect(page.aggregates.netTotal).toBe(1000)
  })
})
