import { afterAll, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { queryRaids, queryStatistics } from '@main/services/ledger-query'
import type { RaidFilter, StatisticsData } from '@shared/types'
import {
  addCharacter,
  addRaid,
  closeAll,
  makeDb,
  makeRandom,
  randomStartedAt,
  seedRaids
} from './helpers/seed-raids'

/**
 * 100 组随机筛选的对账（E03-S3 / INV-5）。
 *
 * 手写几个「刚好对上」的用例证明不了什么：口径分叉的典型症状是大多数组合都对，
 * 只在某个区间边界、某个被排除的场次上差几场。所以这里用固定种子随机 100 组
 * 区间 + 角色 + 副本，逐项比统计页与账本列表。
 *
 * 另外守一条容易忽略的边界：账本列表默认会展示被排除的场次，
 * 所以「默认列表合计 = 计入统计合计 + 被排除合计」必须成立，
 * 而统计页与列表页的数字本来就允许不相等。
 */

const DUNGEONS = ['25人普通洛阳之战', '25人英雄洛阳之战', '10人普通无量宫']

afterAll(closeAll)

function seedMixed(db: Database.Database, seed: number): string[] {
  const chars = ['素霏', '叶无念', '白小楼']
  const ids = chars.map((name) => addCharacter(db, name))
  const rand = makeRandom(seed)

  for (let i = 0; i < 240; i += 1) {
    const excluded = rand() < 0.18
    const income = Math.round(rand() * 40000)
    const expense = Math.round(rand() * 9000)
    addRaid(db, ids[Math.floor(rand() * ids.length)], {
      dungeon: DUNGEONS[Math.floor(rand() * DUNGEONS.length)],
      startedAt: randomStartedAt(rand),
      income,
      expense,
      includeInStats: excluded ? 0 : 1,
      status: excluded ? 'excluded' : 'draft',
      source: rand() < 0.8 ? 'auto' : 'manual'
    })
  }

  return chars
}

function pick<T>(rand: () => number, pool: T[]): T {
  return pool[Math.floor(rand() * pool.length)]
}

/** 由随机数生成一组筛选条件；时间边界故意落在月初月末与午夜 */
function randomFilter(rand: () => number, chars: string[]): RaidFilter {
  const months = [11, 12]
  const filter: RaidFilter = {}
  const mode = Math.floor(rand() * 5)
  const month = pick(rand, months)
  const year = month === 12 ? 2026 : 2025
  const pad = (n: number): string => String(n).padStart(2, '0')

  if (mode === 1) filter.from = `${year}-${pad(month)}-01T00:00:00+08:00`
  if (mode === 2) filter.to = `${year}-${pad(month)}-28T23:59:59+08:00`
  if (mode === 3) {
    filter.from = `${year}-${pad(month)}-01T00:00:00+08:00`
    filter.to = `${year}-${pad(month)}-28T23:59:59+08:00`
  }
  if (mode === 4) {
    // 上界早于下界：两边都必须返回空，而不是一边空一边非空
    filter.from = '2026-12-31T23:59:59+08:00'
    filter.to = '2025-11-01T00:00:00+08:00'
  }

  if (rand() < 0.4) filter.character = pick(rand, chars)
  if (rand() < 0.3) filter.dungeon = pick(rand, DUNGEONS)
  if (rand() < 0.25) filter.source = pick(rand, ['auto', 'manual'] as const)

  return filter
}

/** 统计页只有「区间」和单维度桶；组合筛选没有对应桶，返回 null 表示跳过逐项比较 */
function bucketOf(
  stats: StatisticsData,
  filter: RaidFilter
): { raidCount: number; netTotal: number } | null {
  // 来源维度统计页不拆桶，没有可比的对象
  if (filter.source) return null
  const dims = [filter.character, filter.dungeon].filter(Boolean).length
  if (dims > 1) return null

  if (filter.character) {
    const bucket = stats.byCharacter.find((item) => item.label === filter.character)
    return { raidCount: bucket?.raidCount ?? 0, netTotal: bucket?.netTotal ?? 0 }
  }
  if (filter.dungeon) {
    const bucket = stats.byDungeon.find((item) => item.label === filter.dungeon)
    return { raidCount: bucket?.raidCount ?? 0, netTotal: bucket?.netTotal ?? 0 }
  }
  return { raidCount: stats.overview.raidCount, netTotal: stats.overview.netTotal }
}

describe('随机筛选 100 组对账', () => {
  it('统计页与账本「计入统计」聚合逐项相等', () => {
    const db = makeDb()
    const chars = seedMixed(db, 424242)
    const rand = makeRandom(90001)

    for (let i = 0; i < 100; i += 1) {
      const filter = randomFilter(rand, chars)

      // 统计页只有区间维度，所以按区间取全量，再用角色/副本桶去比
      const stats = queryStatistics(db, { from: filter.from, to: filter.to })
      const page = queryRaids(db, { ...filter, stats: 'included', pageSize: 200 })

      const bucket = bucketOf(stats, filter)
      const label = `第 ${i + 1} 组 ${JSON.stringify(filter)}`

      if (bucket) {
        expect(page.aggregates.count, label).toBe(bucket.raidCount)
        expect(page.aggregates.netTotal, label).toBe(bucket.netTotal)
      }

      // 每组的内部一致性总是要查的：收入 - 支出 = 净额
      expect(page.aggregates.incomeTotal - page.aggregates.expenseTotal, label).toBe(
        page.aggregates.netTotal
      )

      // 分组之和 = 合计，防止「合计对、排行错」
      if (!filter.character && !filter.dungeon && !filter.source) {
        const sumNet = stats.byCharacter.reduce((acc, item) => acc + item.netTotal, 0)
        const sumDungeon = stats.byDungeon.reduce((acc, item) => acc + item.netTotal, 0)
        expect(sumNet, label).toBe(stats.overview.netTotal)
        expect(sumDungeon, label).toBe(stats.overview.netTotal)
      }
    }
  })

  it('默认列表合计 = 计入统计合计 + 被排除合计', () => {
    const db = makeDb()
    const chars = seedMixed(db, 777)
    const rand = makeRandom(12345)

    for (let i = 0; i < 30; i += 1) {
      const filter = randomFilter(rand, chars)
      const all = queryRaids(db, { ...filter, pageSize: 200 })
      const included = queryRaids(db, { ...filter, stats: 'included', pageSize: 200 })
      const excluded = queryRaids(db, { ...filter, stats: 'excluded', pageSize: 200 })

      expect(all.aggregates.count).toBe(included.aggregates.count + excluded.aggregates.count)
      expect(all.aggregates.netTotal).toBe(
        included.aggregates.netTotal + excluded.aggregates.netTotal
      )
    }
  })

  it('被排除场次只进列表、不进统计', () => {
    const db = makeDb()
    const id = addCharacter(db, '素霏')
    addRaid(db, id, {
      dungeon: '5人英雄梵空禅院',
      startedAt: '2026-12-10T20:00:00+08:00',
      income: 3000,
      expense: 0,
      includeInStats: 0,
      status: 'excluded'
    })
    addRaid(db, id, {
      dungeon: '25人普通洛阳之战',
      startedAt: '2026-12-10T21:00:00+08:00',
      income: 20000,
      expense: 5000
    })

    const stats = queryStatistics(db, {})
    expect(stats.overview.raidCount).toBe(1)
    expect(stats.overview.netTotal).toBe(15000)

    const all = queryRaids(db, { pageSize: 200 })
    expect(all.aggregates.count).toBe(2)
    expect(all.aggregates.netTotal).toBe(18000)
  })

  it('随机造数后，列表总数不丢不重', () => {
    const db = makeDb()
    seedRaids(db, 2000, 4, 99)
    const all = queryRaids(db, { pageSize: 200 })
    const included = queryRaids(db, { stats: 'included', pageSize: 200 })
    const excluded = queryRaids(db, { stats: 'excluded', pageSize: 200 })
    expect(all.aggregates.count).toBe(2000)
    expect(included.aggregates.count + excluded.aggregates.count).toBe(2000)
  })
})
