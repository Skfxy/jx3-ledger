import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { listRaidDetails, listRecentEdits, mergeRaids, splitRaid, undoEdit } from '@main/services/ledger-edit'

/**
 * 改账层的测试。
 *
 * 这里不经过 importArchive：它的 ±2 小时冲突裁决会把第二条待合并的场次直接标成
 * excluded，那样测试测的就不是合并、而是导入。所以直接建行，让每条用例的初始状态是自己写的。
 */

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-edit-'))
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
  dungeon?: string
  startedAt?: string
  status?: 'draft' | 'confirmed' | 'excluded'
  /** null 表示没有档案身份（拆分出来的场次就是这种） */
  hash?: string | null
  lootCount?: number
  accountCount?: number
}

function seedCharacter(db: DatabaseHandle): number {
  const info = db.db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES ('素霏', '未知', NULL, 0, 'x/素霏', datetime('now'), datetime('now'))`
    )
    .run()
  return Number(info.lastInsertRowid)
}

function seedRaid(db: DatabaseHandle, characterId: number, options: SeedOptions = {}): number {
  const {
    dungeon = '25人英雄洛阳之战',
    startedAt = '2026-12-07T20:43:37+08:00',
    status = 'draft',
    hash = `hash-${Math.random()}`,
    lootCount = 2,
    accountCount = 2
  } = options

  const info = db.db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         player_count, player_count_confirmed, include_in_stats,
         status, source, source_file, content_hash,
         income_total, expense_total, net_total, created_at, updated_at
       ) VALUES (?, ?, '英雄', ?, NULL, 25, 0, 1, ?, 'auto', 'x.jx3dat', ?, 0, 0, 0, datetime('now'), datetime('now'))`
    )
    .run(characterId, dungeon, startedAt, status, hash)
  const raidId = Number(info.lastInsertRowid)

  const loot = db.db.prepare(
    `INSERT INTO raid_loot (raid_id, record_key, item_name, quality, source_npc, buyer, price, category, n_ui_id, occurred_at)
     VALUES (?, ?, ?, 5, '李复', '素霏', ?, 'loot', 1001, ?)`
  )
  for (let i = 0; i < lootCount; i += 1) {
    loot.run(raidId, `loot-${raidId}-${i}`, `物品${raidId}-${i}`, 1000 + i, startedAt)
  }

  const account = db.db.prepare(
    `INSERT INTO raid_accounts (raid_id, record_key, character_name, counterparty, direction, amount, kind, map_id, occurred_at)
     VALUES (?, ?, '素霏', '素霏', 'income', ?, 'trade', 1001, ?)`
  )
  for (let i = 0; i < accountCount; i += 1) {
    account.run(raidId, `acc-${raidId}-${i}`, 1000 + i, startedAt)
  }

  return raidId
}

function raidRow(db: DatabaseHandle, id: number): Record<string, unknown> {
  return db.db.prepare('SELECT * FROM raids WHERE id = ?').get(id) as Record<string, unknown>
}

function countOf(db: DatabaseHandle, table: string, raidId: number): number {
  const row = db.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE raid_id = ?`).get(raidId) as {
    n: number
  }
  return row.n
}

describe('mergeRaids · 合并', () => {
  it('同角色同地图间隔 1 小时：明细并集、被并方标已排除、两侧重算', () => {
    const db = makeDb()
    const characterId = seedCharacter(db)
    const keepId = seedRaid(db, characterId, { startedAt: '2026-12-07T20:00:00+08:00', hash: 'h1' })
    const mergeId = seedRaid(db, characterId, { startedAt: '2026-12-07T21:00:00+08:00', hash: 'h2' })

    const result = mergeRaids(db.db, keepId, mergeId)
    expect(result.ok).toBe(true)

    // 明细全在保留方，被并方空
    expect(countOf(db, 'raid_loot', keepId)).toBe(4)
    expect(countOf(db, 'raid_accounts', keepId)).toBe(4)
    expect(countOf(db, 'raid_loot', mergeId)).toBe(0)

    const keep = raidRow(db, keepId)
    expect(keep.income_total).toBe(4002) // 每场 (1000+1001)，两场并集
    expect(keep.status).toBe('draft')

    const merged = raidRow(db, mergeId)
    expect(merged.status).toBe('excluded')
    expect(String(merged.note)).toContain(`已合并到 #${keepId}`)
    expect(merged.income_total).toBe(0)

    // 一条 edit_logs，且能列出
    const edits = listRecentEdits(db.db)
    expect(edits).toHaveLength(1)
    expect(edits[0].op).toBe('merge')
    expect(edits[0].undone).toBe(false)
  })

  it('不同地图 / 相隔 3 小时 / 非草稿：拒绝且不动任何数据', () => {
    const db = makeDb()
    const characterId = seedCharacter(db)
    const base = seedRaid(db, characterId, { startedAt: '2026-12-07T20:00:00+08:00', hash: 'h1' })

    const otherDungeon = seedRaid(db, characterId, {
      dungeon: '25人普通白帝江关',
      startedAt: '2026-12-07T20:30:00+08:00',
      hash: 'h2'
    })
    expect(mergeRaids(db.db, base, otherDungeon).ok).toBe(false)

    const later = seedRaid(db, characterId, { startedAt: '2026-12-07T23:30:00+08:00', hash: 'h3' })
    expect(mergeRaids(db.db, base, later).ok).toBe(false)

    const confirmed = seedRaid(db, characterId, {
      startedAt: '2026-12-07T20:10:00+08:00',
      status: 'confirmed',
      hash: 'h4'
    })
    const rejected = mergeRaids(db.db, base, confirmed)
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) expect(rejected.reason).toContain('草稿')

    // 三条都没被改
    expect(countOf(db, 'raid_loot', base)).toBe(2)
    expect(listRecentEdits(db.db)).toHaveLength(0)
  })
})

describe('splitRaid · 拆分', () => {
  it('勾 1 条掉落 + 1 条收支：新建草稿场次，hash 为空，两侧重算', () => {
    const db = makeDb()
    const characterId = seedCharacter(db)
    const raidId = seedRaid(db, characterId, { hash: 'h1' })

    const details = listRaidDetails(db.db, raidId)
    expect(details).toHaveLength(4)
    const oneLoot = details.find((row) => row.kind === 'loot')!
    const oneAccount = details.find((row) => row.kind === 'account')!

    const result = splitRaid(db.db, raidId, [oneLoot.id], [oneAccount.id])
    expect(result.ok).toBe(true)

    expect(countOf(db, 'raid_loot', raidId)).toBe(1)
    expect(countOf(db, 'raid_accounts', raidId)).toBe(1)

    const newId = Number(
      (db.db.prepare('SELECT MAX(id) AS id FROM raids').get() as { id: number }).id
    )
    const created = raidRow(db, newId)
    expect(created.status).toBe('draft')
    expect(created.content_hash).toBeNull()
    expect(created.dungeon_name).toBe('25人英雄洛阳之战')
    expect(created.income_total).toBe(oneAccount.direction === 'income' ? oneAccount.amount : 0)

    const source = raidRow(db, raidId)
    expect(source.income_total).toBe(2001 - (oneAccount.direction === 'income' ? oneAccount.amount : 0))

    const edits = listRecentEdits(db.db)
    expect(edits[0].op).toBe('split')
  })

  it('把全部明细都勾走：拒绝，库不变', () => {
    const db = makeDb()
    const characterId = seedCharacter(db)
    const raidId = seedRaid(db, characterId, { hash: 'h1' })

    const details = listRaidDetails(db.db, raidId)
    const lootIds = details.filter((row) => row.kind === 'loot').map((row) => row.id)
    const accountIds = details.filter((row) => row.kind === 'account').map((row) => row.id)

    const result = splitRaid(db.db, raidId, lootIds, accountIds)
    expect(result.ok).toBe(false)
    expect(countOf(db, 'raid_loot', raidId)).toBe(2)
    expect(listRecentEdits(db.db)).toHaveLength(0)
  })
})

describe('undoEdit · 撤销', () => {
  it('撤销合并：明细回原场、状态与备注还原、汇总回到合并前', () => {
    const db = makeDb()
    const characterId = seedCharacter(db)
    const keepId = seedRaid(db, characterId, { startedAt: '2026-12-07T20:00:00+08:00', hash: 'h1' })
    const mergeId = seedRaid(db, characterId, { startedAt: '2026-12-07T21:00:00+08:00', hash: 'h2' })

    const merged = mergeRaids(db.db, keepId, mergeId)
    expect(merged.ok).toBe(true)
    if (!merged.ok) return

    const undone = undoEdit(db.db, merged.logId)
    expect(undone.ok).toBe(true)

    expect(countOf(db, 'raid_loot', mergeId)).toBe(2)
    expect(countOf(db, 'raid_accounts', mergeId)).toBe(2)
    expect(countOf(db, 'raid_loot', keepId)).toBe(2)

    const keep = raidRow(db, keepId)
    expect(keep.income_total).toBe(2001)
    expect(keep.status).toBe('draft')

    const restored = raidRow(db, mergeId)
    expect(restored.status).toBe('draft')
    expect(restored.note).toBeNull()
    expect(restored.income_total).toBe(2001)

    // 记录本身标成已撤销，不能再撤第二次
    expect(listRecentEdits(db.db)[0].undone).toBe(true)
    expect(undoEdit(db.db, merged.logId).ok).toBe(false)
  })

  it('撤销拆分：新场次被删掉，明细回到原场次', () => {
    const db = makeDb()
    const characterId = seedCharacter(db)
    const raidId = seedRaid(db, characterId, { hash: 'h1' })

    const details = listRaidDetails(db.db, raidId)
    const lootId = details.find((row) => row.kind === 'loot')!.id

    const split = splitRaid(db.db, raidId, [lootId], [])
    expect(split.ok).toBe(true)
    if (!split.ok) return

    const undone = undoEdit(db.db, split.logId)
    expect(undone.ok).toBe(true)

    expect(countOf(db, 'raid_loot', raidId)).toBe(2)
    const raidCount = db.db.prepare('SELECT COUNT(*) AS n FROM raids').get() as { n: number }
    expect(raidCount.n).toBe(1)
  })

  it('新场次后来又加过明细：拒绝撤销，避免连带删掉', () => {
    const db = makeDb()
    const characterId = seedCharacter(db)
    const raidId = seedRaid(db, characterId, { hash: 'h1' })

    const details = listRaidDetails(db.db, raidId)
    const lootId = details.find((row) => row.kind === 'loot')!.id
    const split = splitRaid(db.db, raidId, [lootId], [])
    expect(split.ok).toBe(true)
    if (!split.ok) return

    const newId = (db.db.prepare('SELECT MAX(id) AS id FROM raids').get() as { id: number }).id
    db.db
      .prepare(
        `INSERT INTO raid_accounts (raid_id, record_key, character_name, counterparty, direction, amount, kind, map_id, occurred_at)
         VALUES (?, 'later', '素霏', '素霏', 'income', 500, 'manual', NULL, NULL)`
      )
      .run(newId)

    const undone = undoEdit(db.db, split.logId)
    expect(undone.ok).toBe(false)
    expect(countOf(db, 'raid_accounts', newId)).toBe(1)
  })
})

