import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { queryRaids } from '@main/services/ledger-query'

/**
 * 查询层的用例只关心一件事：这一页的行、总数、合计能不能对上同一句 WHERE。
 * 造数直接写库，不经过导入——测试不该被解析层的规则牵着走。
 */

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-query-'))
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
  character?: string
  dungeon?: string
  startedAt?: string
  source?: 'auto' | 'manual'
  status?: 'draft' | 'confirmed' | 'excluded'
  includeInStats?: 0 | 1
  income?: number
  expense?: number
}

let characterCache = new Map<string, number>()

function characterId(db: DatabaseHandle, name: string): number {
  const cached = characterCache.get(name)
  if (cached) return cached
  const info = db.db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, '双梦', NULL, 0, ?, datetime('now'), datetime('now'))`
    )
    .run(name, `x/${name}`)
  const id = Number(info.lastInsertRowid)
  characterCache.set(name, id)
  return id
}

function seedRaid(db: DatabaseHandle, options: SeedOptions = {}): number {
  const {
    character = '素霏',
    dungeon = '25人英雄洛阳之战',
    startedAt = '2026-12-07T20:43:37+08:00',
    source = 'auto',
    status = 'draft',
    includeInStats = 1,
    income = 1000,
    expense = 200
  } = options

  const info = db.db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         player_count, player_count_confirmed, include_in_stats,
         status, source, source_file, content_hash,
         income_total, expense_total, net_total, created_at, updated_at
       ) VALUES (?, ?, '英雄', ?, NULL, 25, 0, ?, ?, ?, 'x.jx3dat', NULL, ?, ?, ?, datetime('now'), datetime('now'))`
    )
    .run(
      characterId(db, character),
      dungeon,
      startedAt,
      includeInStats,
      status,
      source,
      income,
      expense,
      income - expense
    )
  return Number(info.lastInsertRowid)
}

describe('queryRaids · 筛选', () => {
  it('不传条件：返回全部、聚合与 facets 对得上', () => {
    characterCache = new Map()
    const db = makeDb()
    seedRaid(db, { character: '素霏', dungeon: '25人英雄洛阳之战', income: 1000, expense: 200 })
    seedRaid(db, { character: '青栀', dungeon: '10人普通白帝江关', income: 500, expense: 0 })

    const page = queryRaids(db.db)
    expect(page.total).toBe(2)
    expect(page.rows).toHaveLength(2)
    expect(page.aggregates.count).toBe(2)
    expect(page.aggregates.incomeTotal).toBe(1500)
    expect(page.aggregates.expenseTotal).toBe(200)
    expect(page.aggregates.netTotal).toBe(1300)
    expect(page.facets.characters).toEqual(['青栀', '素霏'].sort())
    expect(page.facets.dungeons).toContain('10人普通白帝江关')
  })

  it('列表行带结束时间、备注与明细构成，供账本表直接展示', () => {
    characterCache = new Map()
    const db = makeDb()
    const id = seedRaid(db, { income: 3000, expense: 800 })
    db.db
      .prepare(
        `INSERT INTO raid_accounts (raid_id, record_key, character_name, direction, amount, kind, occurred_at)
         VALUES (?, 'k1', '素霏', 'income', 2500, 'salary', '2026-12-07 22:00:00'),
                (?, 'k2', '素霏', 'income', 500, 'subsidy', '2026-12-07 22:01:00'),
                (?, 'k3', '素霏', 'expense', 800, 'trade', '2026-12-07 21:30:00')`
      )
      .run(id, id, id)
    db.db
      .prepare("UPDATE raids SET ended_at = '2026-12-07 22:10:00', note = '拍团总收入 9000 金 · 25 人' WHERE id = ?")
      .run(id)

    const row = queryRaids(db.db).rows[0]
    expect(row.endedAt).toBe('2026-12-07 22:10:00')
    expect(row.note).toContain('拍团总收入 9000 金')
    expect(row.salary).toBe(2500)
    expect(row.subsidy).toBe(500)
    expect(row.trade).toBe(800)
  })

  it('按来源筛：自动记录一条不剩', () => {
    characterCache = new Map()
    const db = makeDb()
    seedRaid(db, { source: 'auto' })
    seedRaid(db, { source: 'manual' })
    seedRaid(db, { source: 'manual', dungeon: '10人普通白帝江关' })

    const page = queryRaids(db.db, { source: 'manual' })
    expect(page.total).toBe(2)
    expect(page.rows.every((row) => row.source === 'manual')).toBe(true)
    expect(page.aggregates.count).toBe(2)
  })

  it('按时间范围筛：区间外的行不进结果，也不进合计', () => {
    characterCache = new Map()
    const db = makeDb()
    seedRaid(db, { startedAt: '2026-11-05T20:00:00+08:00', income: 100 })
    seedRaid(db, { startedAt: '2026-11-20T20:00:00+08:00', income: 200 })
    seedRaid(db, { startedAt: '2026-12-02T20:00:00+08:00', income: 400 })

    const page = queryRaids(db.db, {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T23:59:59.000Z'
    })
    expect(page.total).toBe(2)
    expect(page.aggregates.incomeTotal).toBe(300)
  })

  it('已排除与角色条件：只回 excluded', () => {
    characterCache = new Map()
    const db = makeDb()
    seedRaid(db, { status: 'draft' })
    seedRaid(db, { status: 'excluded' })

    const excluded = queryRaids(db.db, { stats: 'excluded' })
    expect(excluded.total).toBe(1)
    expect(excluded.rows[0].status).toBe('excluded')

    const included = queryRaids(db.db, { stats: 'included' })
    expect(included.total).toBe(1)
    expect(included.rows[0].status).toBe('draft')
  })

  it('关键词命中副本名', () => {
    characterCache = new Map()
    const db = makeDb()
    seedRaid(db, { dungeon: '25人英雄洛阳之战' })
    seedRaid(db, { dungeon: '10人普通白帝江关', character: '青栀' })

    const page = queryRaids(db.db, { keyword: '白帝' })
    expect(page.total).toBe(1)
    expect(page.rows[0].dungeon).toBe('10人普通白帝江关')
  })
})

describe('queryRaids · 分页与排序', () => {
  it('分页：第二页拿到第三四条，合计仍是全量', () => {
    characterCache = new Map()
    const db = makeDb()
    for (let i = 0; i < 5; i += 1) {
      seedRaid(db, {
        startedAt: `2026-12-0${i + 1}T20:00:00+08:00`,
        income: 100 * (i + 1),
        expense: 0
      })
    }

    const page = queryRaids(db.db, { page: 2, pageSize: 2 })
    expect(page.total).toBe(5)
    expect(page.rows).toHaveLength(2)
    // 默认按开始时间倒序：第 3、4 条是 12-03 与 12-02
    expect(page.rows[0].startedAt).toContain('2026-12-03')
    expect(page.rows[1].startedAt).toContain('2026-12-02')
    expect(page.aggregates.incomeTotal).toBe(1500)
  })

  it('按净额升序排：最亏的在前', () => {
    characterCache = new Map()
    const db = makeDb()
    seedRaid(db, { income: 100, expense: 0 })
    seedRaid(db, { income: 0, expense: 300 })
    seedRaid(db, { income: 900, expense: 0 })

    const page = queryRaids(db.db, { sortBy: 'net', sortOrder: 'asc' })
    expect(page.rows.map((row) => row.net)).toEqual([-300, 100, 900])
  })

  it('非法排序字段与越界分页：回退默认，不报错', () => {
    characterCache = new Map()
    const db = makeDb()
    seedRaid(db)

    const page = queryRaids(db.db, {
      sortBy: 'drop table raids' as never,
      sortOrder: 'asc',
      page: 0,
      pageSize: 9999
    })
    expect(page.total).toBe(1)
    expect(page.page).toBe(1)
    expect(page.pageSize).toBe(200)
  })

  it('空库：返回空页而不是抛错', () => {
    characterCache = new Map()
    const db = makeDb()
    const page = queryRaids(db.db, { keyword: '不存在' })
    expect(page.total).toBe(0)
    expect(page.rows).toEqual([])
    expect(page.aggregates.count).toBe(0)
  })
})
