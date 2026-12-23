import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { setCharacterGold, setCharacterGoldIncluded, MAX_CHARACTER_GOLD } from '@main/services/character-gold'
import { queryCharacters } from '@main/services/ledger-query'

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-char-gold-'))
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
      // ignore
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function addCharacter(handle: DatabaseHandle, name: string, server = '梦江南'): number {
  const info = handle.db
    .prepare('INSERT INTO characters (name, server) VALUES (?, ?)')
    .run(name, server)
  return Number(info.lastInsertRowid)
}

describe('角色背包金币', () => {
  it('新角色默认金币 0、计入合计、无更新时间', () => {
    const handle = makeDb()
    addCharacter(handle, '叶无念')
    const rows = queryCharacters(handle.db)
    expect(rows[0]).toMatchObject({ gold: 0, goldIncluded: true, goldUpdatedAt: null })
  })

  it('写入合法金币并记录更新时间；查询返回最新值', () => {
    const handle = makeDb()
    const id = addCharacter(handle, '叶无念')
    expect(setCharacterGold(handle.db, { characterId: id, gold: 12345 }).ok).toBe(true)
    const rows = queryCharacters(handle.db)
    expect(rows[0]?.gold).toBe(12345)
    expect(rows[0]?.goldUpdatedAt).toBeTruthy()
  })

  it('拒绝负数、小数、超上限与不存在的角色', () => {
    const handle = makeDb()
    const id = addCharacter(handle, '叶无念')
    expect(setCharacterGold(handle.db, { characterId: id, gold: -1 })).toEqual({
      ok: false,
      reason: 'invalid-gold'
    })
    expect(setCharacterGold(handle.db, { characterId: id, gold: 1.5 })).toEqual({
      ok: false,
      reason: 'invalid-gold'
    })
    expect(setCharacterGold(handle.db, { characterId: id, gold: MAX_CHARACTER_GOLD + 1 })).toEqual({
      ok: false,
      reason: 'invalid-gold'
    })
    expect(setCharacterGold(handle.db, { characterId: 99999, gold: 10 })).toEqual({
      ok: false,
      reason: 'not-found'
    })
  })

  it('切换计入合计开关并持久化', () => {
    const handle = makeDb()
    const id = addCharacter(handle, '叶无念')
    setCharacterGold(handle.db, { characterId: id, gold: 8800 })
    expect(setCharacterGoldIncluded(handle.db, { characterId: id, included: false }).ok).toBe(true)
    expect(queryCharacters(handle.db)[0]).toMatchObject({ gold: 8800, goldIncluded: false })
    expect(setCharacterGoldIncluded(handle.db, { characterId: id, included: true }).ok).toBe(true)
    expect(queryCharacters(handle.db)[0]?.goldIncluded).toBe(true)
  })
})