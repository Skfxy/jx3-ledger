import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { deleteCharacter, deleteRaid } from '@main/services/ledger-delete'
import { ChatlogLedger, contentHashOf } from '@main/services/chatlog-ledger'
import { describeDungeon } from '@main/services/chatlog-parse'
import type { ChatSignal } from '@main/services/chatlog-watcher'

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const KEY = '432345564259376294@zhcn_hd'

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-delete-'))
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
      // Windows 句柄偶尔释放慢，不影响断言
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function seedCharacter(handle: DatabaseHandle, name = '叶无念'): number {
  const info = handle.db
    .prepare('INSERT INTO characters (name, server, role_dir) VALUES (?, ?, ?)')
    .run(name, '梦江南', KEY)
  return Number(info.lastInsertRowid)
}

function seedRaid(
  handle: DatabaseHandle,
  characterId: number,
  options: { source?: 'auto' | 'manual'; hash?: string; endedAt?: string } = {}
): number {
  const source = options.source ?? 'manual'
  const hash = options.hash ?? null
  const info = handle.db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         status, source, content_hash, income_total, expense_total, net_total
       ) VALUES (?, '25人英雄洛阳之战', '英雄', '2026-12-14 21:47:08', ?, 'draft', ?, ?, 16888, 13100, 3788)`
    )
    .run(characterId, options.endedAt ?? '2026-12-14 22:54:14', source, hash)
  const raidId = Number(info.lastInsertRowid)
  handle.db
    .prepare(
      `INSERT INTO raid_loot (raid_id, item_name, buyer, price, category)
       VALUES (?, '元元衣·霸刀', '叶无念', 10000, 'loot')`
    )
    .run(raidId)
  handle.db
    .prepare(
      `INSERT INTO raid_accounts (raid_id, character_name, direction, amount, kind)
       VALUES (?, '叶无念', 'income', 16888, 'salary')`
    )
    .run(raidId)
  handle.db
    .prepare(
      `INSERT INTO raid_chat_sources (raid_id, kind, occurred_at, text)
       VALUES (?, 'settle', '2026-12-14 22:54:14', '将通过邮件发放工资')`
    )
    .run(raidId)
  handle.db
    .prepare(
      `INSERT INTO edit_logs (target_table, target_id, action, before_json)
       VALUES ('raids', ?, 'update', '{"op":"adjust"}')`
    )
    .run(raidId)
  return raidId
}

function counts(handle: DatabaseHandle, table: string): number {
  return Number(
    (handle.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
  )
}

describe('删除账目与删除角色', () => {
  it('删除手动账目：账目、收支、掉落、聊天来源和改账记录一并清除，不写墓碑', () => {
    const handle = makeDb()
    const characterId = seedCharacter(handle)
    const raidId = seedRaid(handle, characterId, { source: 'manual' })

    expect(deleteRaid(handle.db, raidId)).toEqual({ ok: true })
    expect(counts(handle, 'raids')).toBe(0)
    expect(counts(handle, 'raid_loot')).toBe(0)
    expect(counts(handle, 'raid_accounts')).toBe(0)
    expect(counts(handle, 'raid_chat_sources')).toBe(0)
    expect(counts(handle, 'edit_logs')).toBe(0)
    expect(counts(handle, 'deleted_raids')).toBe(0)

    const again = deleteRaid(handle.db, raidId)
    expect(again.ok).toBe(false)
    expect(again.reason).toContain('不存在')
  })

  it('删除自动账目：写墓碑（content_hash + 角色 key + ended_at），防止重启补账复活', () => {
    const handle = makeDb()
    const characterId = seedCharacter(handle)
    const hash = contentHashOf(KEY, 1797260054)
    const raidId = seedRaid(handle, characterId, {
      source: 'auto',
      hash,
      endedAt: '2026-12-14 22:54:14'
    })

    expect(deleteRaid(handle.db, raidId)).toEqual({ ok: true })
    expect(counts(handle, 'raids')).toBe(0)
    const tombstone = handle.db
      .prepare('SELECT content_hash, character_key, ended_at FROM deleted_raids')
      .get() as { content_hash: string; character_key: string; ended_at: string }
    expect(tombstone.content_hash).toBe(hash)
    expect(tombstone.character_key).toBe(KEY)
    expect(tombstone.ended_at).toBe('2026-12-14 22:54:14')
  })

  it('删除角色：级联删除名下全部账目并返回删除场次数，自动账目写墓碑', () => {
    const handle = makeDb()
    const characterId = seedCharacter(handle)
    const autoHash = contentHashOf(KEY, 1797260054)
    seedRaid(handle, characterId, { source: 'auto', hash: autoHash })
    seedRaid(handle, characterId, { source: 'manual' })

    const result = deleteCharacter(handle.db, characterId)
    expect(result).toEqual({ ok: true, deletedRaids: 2 })
    expect(counts(handle, 'characters')).toBe(0)
    expect(counts(handle, 'raids')).toBe(0)
    expect(counts(handle, 'raid_loot')).toBe(0)
    expect(counts(handle, 'raid_accounts')).toBe(0)
    expect(counts(handle, 'raid_chat_sources')).toBe(0)
    expect(counts(handle, 'edit_logs')).toBe(0)
    // 只有自动账目写墓碑
    expect(counts(handle, 'deleted_raids')).toBe(1)

    const again = deleteCharacter(handle.db, characterId)
    expect(again.ok).toBe(false)
    expect(again.reason).toContain('不存在')
  })

  it('删除没有账目的角色也能成功', () => {
    const handle = makeDb()
    const characterId = seedCharacter(handle)
    expect(deleteCharacter(handle.db, characterId)).toEqual({ ok: true, deletedRaids: 0 })
    expect(counts(handle, 'characters')).toBe(0)
  })

  it('非法 id 返回参数不合法', () => {
    const handle = makeDb()
    expect(deleteRaid(handle.db, 0)).toEqual({ ok: false, reason: '参数不合法' })
    expect(deleteCharacter(handle.db, -1)).toEqual({ ok: false, reason: '参数不合法' })
  })
})

function makeLedger(handle: DatabaseHandle): ChatlogLedger {
  return new ChatlogLedger({
    getDb: () => handle.db,
    resolveCharacter: () => ({ name: '叶无念', server: '梦江南' })
  })
}

const T_START = 1797256028
const T_SETTLE = 1797260024
const T_GAIN = 1797260054
const FILE = 'C:/fake/chatlog.v2.db'

function playRaid(ledger: ChatlogLedger, offset = 0): ReturnType<ChatlogLedger['handle']> {
  const start = T_START + offset
  const settle = T_SETTLE + offset
  const gain = T_GAIN + offset
  ledger.handle({ kind: 'raid-start', characterKey: KEY, file: FILE, time: start })
  ledger.handle({
    kind: 'raid-name',
    characterKey: KEY,
    file: FILE,
    time: start + 60,
    dungeon: describeDungeon('25人英雄洛阳之战')
  })
  ledger.handle({ kind: 'settle-request', characterKey: KEY, file: FILE, time: settle })
  return ledger.handle({
    kind: 'money-gain',
    characterKey: KEY,
    file: FILE,
    time: gain,
    cents: 1688800
  } satisfies ChatSignal)
}

describe('删除后的聊天补账防复活', () => {
  it('删除自动账目后重放同一场结算：返回 skipped(user-deleted)，不重建账目', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    playRaid(ledger)
    const raid = handle.db.prepare('SELECT id FROM raids').get() as { id: number }
    expect(deleteRaid(handle.db, raid.id)).toEqual({ ok: true })

    // 模拟程序重启：新的 ChatlogLedger 回看同一段聊天记录
    const restarted = makeLedger(handle)
    const outcome = playRaid(restarted)
    expect(outcome.action).toBe('skipped')
    expect(outcome.reason).toBe('user-deleted')
    expect(counts(handle, 'raids')).toBe(0)
  })

  it('删除角色后回看重放：不会把角色和账目重新建回来', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    playRaid(ledger)
    const character = handle.db.prepare('SELECT id FROM characters').get() as { id: number }
    expect(deleteCharacter(handle.db, character.id)).toEqual({ ok: true, deletedRaids: 1 })

    const restarted = makeLedger(handle)
    playRaid(restarted)
    expect(counts(handle, 'characters')).toBe(0)
    expect(counts(handle, 'raids')).toBe(0)
  })

  it('删除后时间窗之外的新一场照常入账', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    playRaid(ledger)
    const raid = handle.db.prepare('SELECT id FROM raids').get() as { id: number }
    expect(deleteRaid(handle.db, raid.id)).toEqual({ ok: true })

    const restarted = makeLedger(handle)
    playRaid(restarted, 7200)
    expect(counts(handle, 'raids')).toBe(1)
  })
})