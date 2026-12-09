import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { listRaidExpenses, queryRaids } from '@main/services/ledger-query'

/**
 * 支出下钻只回答"这笔钱买到了什么"，不承担对账责任。
 * 因此每个用例都盯着同一条线：明细合计必须等于行上的支出。
 */

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-expenses-'))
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

function ensureCharacter(db: DatabaseHandle, character: string): number {
  const existing = db.db
    .prepare('SELECT id FROM characters WHERE name = ? AND server = ?')
    .get(character, '双梦') as { id: number } | undefined
  if (existing) return existing.id

  const row = db.db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, '双梦', NULL, 0, ?, datetime('now'), datetime('now'))`
    )
    .run(character, `x/${character}`)
  return Number(row.lastInsertRowid)
}

function seedRaid(db: DatabaseHandle, character: string, dungeon: string, expense: number): number {
  const characterId = ensureCharacter(db, character)

  const raidRow = db.db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         player_count, player_count_confirmed, include_in_stats,
         status, source, source_file, content_hash,
         income_total, expense_total, net_total, created_at, updated_at
       ) VALUES (?, ?, '英雄', '2026-12-07T20:43:37+08:00', NULL,
         25, 0, 1, 'draft', 'auto', 'x.jx3dat', NULL,
         0, ?, ?, datetime('now'), datetime('now'))`
    )
    .run(characterId, dungeon, expense, -expense)

  return Number(raidRow.lastInsertRowid)
}

function addLoot(
  db: DatabaseHandle,
  raidId: number,
  buyer: string,
  itemName: string,
  price: number
): void {
  db.db
    .prepare(
      `INSERT INTO raid_loot (raid_id, record_key, item_name, quality, source_npc, buyer, price, category, n_ui_id, occurred_at)
       VALUES (?, NULL, ?, 5, '某 BOSS', ?, ?, 'loot', NULL, NULL)`
    )
    .run(raidId, itemName, buyer, price)
}

describe('listRaidExpenses', () => {
  it('只列本角色买下的东西，合计等于支出', () => {
    const db = makeDb()
    const raidId = seedRaid(db, '素霏', '25人英雄洛阳之战', 1000)
    addLoot(db, raidId, '素霏', '破军腰带', 400)
    addLoot(db, raidId, '素霏', '定国护手', 600)
    // 别人买的不该出现
    addLoot(db, raidId, '青栀', '别人拍的戒指', 9999)

    const detail = listRaidExpenses(db.db, raidId)
    expect(detail.total).toBe(1000)
    expect(detail.items).toHaveLength(2)
    expect(detail.items.map((item) => item.label)).toEqual(['定国护手', '破军腰带'])
    expect(detail.items.reduce((acc, item) => acc + item.amount, 0)).toBe(1000)
  })

  it('明细比总额少时补一条差额，合计仍然对齐', () => {
    const db = makeDb()
    const raidId = seedRaid(db, '素霏', '25人英雄洛阳之战', 1000)
    addLoot(db, raidId, '素霏', '破军腰带', 400)

    const detail = listRaidExpenses(db.db, raidId)
    expect(detail.items).toHaveLength(2)
    expect(detail.items[1]).toEqual({ label: '其他支出', amount: 600 })
    expect(detail.items.reduce((acc, item) => acc + item.amount, 0)).toBe(1000)
  })

  it('没有支出的场次返回空明细', () => {
    const db = makeDb()
    const raidId = seedRaid(db, '素霏', '10人普通白帝江关', 0)
    addLoot(db, raidId, '素霏', '不该出现的掉落', 500)

    expect(listRaidExpenses(db.db, raidId)).toEqual({ items: [], total: 0 })
  })

  it('场次不存在时给空结果，不抛', () => {
    const db = makeDb()
    expect(listRaidExpenses(db.db, 9999)).toEqual({ items: [], total: 0 })
  })
})

describe('queryRaids · 规格字段', () => {
  it('每行都带上由副本名判出的规格', () => {
    const db = makeDb()
    seedRaid(db, '素霏', '25人英雄洛阳之战', 0)
    seedRaid(db, '素霏', '10人普通白帝江关', 0)
    seedRaid(db, '素霏', '无量宫', 0)
    seedRaid(db, '素霏', '雷域大泽', 0)

    const page = queryRaids(db.db, { pageSize: 200 })
    const scales = page.rows.map((row) => `${row.dungeon}:${row.scale}`).sort()
    expect(scales).toEqual(
      ['10人普通白帝江关:10', '25人英雄洛阳之战:25', '无量宫:other', '雷域大泽:unknown'].sort()
    )
  })
})
