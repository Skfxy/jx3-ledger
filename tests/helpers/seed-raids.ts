import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type Database from 'better-sqlite3'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'

/**
 * 统计对账与性能用例的共用夹具（E03-S3）。
 *
 * 造数要能造到 5 万场次，所以全部走一个事务、预编译语句，逐条 `db.prepare` 会慢一个数量级。
 */

export const MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

export function makeDb(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-reconcile-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle.db
}

export function closeAll(): void {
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
}

export function addCharacter(db: Database.Database, name: string, server = '梦江南'): number {
  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, ?, NULL, 0, ?, '2026-01-01T00:00:00+08:00', '2026-01-01T00:00:00+08:00')`
    )
    .run(name, server, `${name}-dir`)
  return Number(info.lastInsertRowid)
}

export interface RaidSeed {
  dungeon: string
  startedAt: string
  income: number
  expense: number
  includeInStats?: number
  status?: 'draft' | 'confirmed' | 'excluded'
  source?: 'auto' | 'manual'
}

export function addRaid(
  db: Database.Database,
  characterId: number,
  seed: RaidSeed
): void {
  db.prepare(
    `INSERT INTO raids (
       character_id, dungeon_name, difficulty, started_at,
       include_in_stats, status, source, income_total, expense_total, net_total
     ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    characterId,
    seed.dungeon,
    seed.startedAt,
    seed.includeInStats ?? 1,
    seed.status ?? 'draft',
    seed.source ?? 'auto',
    seed.income,
    seed.expense,
    seed.income - seed.expense
  )
}

/** 固定种子，失败可复现；不用 Math.random 以免「本地过、CI 挂」 */
export function makeRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

const DUNGEONS = [
  '25人普通洛阳之战',
  '25人英雄洛阳之战',
  '10人普通无量宫',
  '25人普通武狱黑牢',
  '5人英雄梵空禅院'
]

/** 落在 2025-11 ~ 2026-12 之间的 ISO 时间，混两种时区写法（真实库里就是混的） */
export function randomStartedAt(rand: () => number): string {
  const month = 11 + Math.floor(rand() * 14) // 2025-11 起，14 个月
  const year = month > 12 ? 2026 : 2025
  const m = month > 12 ? month - 12 : month
  const day = 1 + Math.floor(rand() * 28)
  const hour = Math.floor(rand() * 24)
  const minute = Math.floor(rand() * 60)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const bare = `${year}-${pad(m)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00`
  return rand() < 0.7 ? `${bare}+08:00` : `${bare}.000Z`
}

/** 造 `count` 场次，约 15% 落在口径之外（5 人本 / 被排除） */
export function seedRaids(
  db: Database.Database,
  count: number,
  characterCount = 6,
  seed = 20261211
): number[] {
  const characterIds: number[] = []
  for (let i = 0; i < characterCount; i += 1) {
    characterIds.push(addCharacter(db, `角色${i + 1}`))
  }

  const rand = makeRandom(seed)
  const insert = db.prepare(
    `INSERT INTO raids (
       character_id, dungeon_name, difficulty, started_at,
       include_in_stats, status, source, income_total, expense_total, net_total
     ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
  )

  db.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      const excluded = rand() < 0.15
      const income = Math.round(rand() * 50000)
      const expense = Math.round(rand() * 12000)
      insert.run(
        characterIds[Math.floor(rand() * characterIds.length)],
        DUNGEONS[Math.floor(rand() * DUNGEONS.length)],
        randomStartedAt(rand),
        excluded ? 0 : 1,
        excluded ? 'excluded' : rand() < 0.5 ? 'confirmed' : 'draft',
        rand() < 0.8 ? 'auto' : 'manual',
        income,
        expense,
        income - expense
      )
    }
  })()

  return characterIds
}
