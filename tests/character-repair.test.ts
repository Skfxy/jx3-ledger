import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import iconv from 'iconv-lite'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import {
  findCharacterForChatlog,
  isPlaceholderCharacterName,
  repairPlaceholderCharacters,
  resolveRoleInfoFromDir
} from '@main/services/character-repair'
import { ChatlogLedger } from '@main/services/chatlog-ledger'
import type { ChatSignal } from '@main/services/chatlog-watcher'
import { describeDungeon } from '@main/services/chatlog-parse'

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const GUID = '432345564252924137'
const ROLE_KEY = `${GUID}@zhcn_hd`
const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeDb(): DatabaseHandle {
  const dir = makeDir('jx3-char-repair-')
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

function writeRoleInfo(dataDir: string, overrides: { uid?: string; name?: string; server?: string } = {}): void {
  const roleDir = join(dataDir, ROLE_KEY)
  mkdirSync(roleDir, { recursive: true })
  const content =
    `return {uid="${overrides.uid ?? GUID}",name="${overrides.name ?? '把酒御风'}",` +
    `server="${overrides.server ?? '梦江南'}",edition="zhcn_hd"}`
  writeFileSync(join(roleDir, 'info.jx3dat'), iconv.encode(content, 'gbk'))
}

function addCharacter(
  handle: DatabaseHandle,
  name: string,
  server: string,
  roleDir: string | null
): number {
  const info = handle.db
    .prepare('INSERT INTO characters (name, server, role_dir) VALUES (?, ?, ?)')
    .run(name, server, roleDir)
  return Number(info.lastInsertRowid)
}

function addRaid(handle: DatabaseHandle, characterId: number, name: string): number {
  const info = handle.db
    .prepare(
      `INSERT INTO raids (character_id, dungeon_name, started_at, ended_at, source, content_hash)
       VALUES (?, ?, '2026-12-25 20:00:00', '2026-12-25 21:00:00', 'auto', ?)`
    )
    .run(characterId, name, `chat:${ROLE_KEY}:1798203600`)
  return Number(info.lastInsertRowid)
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

describe('角色名解析与数字占位角色修复', () => {
  it('纯数字/空名识别为占位名', () => {
    expect(isPlaceholderCharacterName('432345564252924137')).toBe(true)
    expect(isPlaceholderCharacterName('  ')).toBe(true)
    expect(isPlaceholderCharacterName('把酒御风')).toBe(false)
  })

  it('优先从角色自己的 info.jx3dat 解析真名与区服', () => {
    const dataDir = makeDir('jx3-role-info-')
    writeRoleInfo(dataDir)
    expect(resolveRoleInfoFromDir(dataDir, ROLE_KEY)).toEqual({
      name: '把酒御风',
      server: '梦江南'
    })
    // uid 对不上、目录名不合法都不认
    writeRoleInfo(dataDir, { uid: '999999' })
    expect(resolveRoleInfoFromDir(dataDir, ROLE_KEY)).toBeNull()
    expect(resolveRoleInfoFromDir(dataDir, '../evil@zhcn_hd')).toBeNull()
  })

  it('把数字占位角色并入同一 role_dir 的真名角色，迁移账目和明细角色名', () => {
    const handle = makeDb()
    const dataDir = makeDir('jx3-role-repair-')
    writeRoleInfo(dataDir)
    const placeholderId = addCharacter(handle, GUID, '未知', ROLE_KEY)
    const realId = addCharacter(handle, '把酒御风', '梦江南', null)
    const raidId = addRaid(handle, placeholderId, '25人英雄洛阳之战')
    handle.db
      .prepare(
        `INSERT INTO raid_accounts (raid_id, record_key, character_name, direction, amount, kind)
         VALUES (?, 'chat:income', ?, 'income', 1234, 'salary')`
      )
      .run(raidId, GUID)

    expect(repairPlaceholderCharacters(handle.db, dataDir)).toBe(1)

    const characters = handle.db
      .prepare('SELECT id, name, server, role_dir FROM characters')
      .all() as Array<{ id: number; name: string; server: string; role_dir: string | null }>
    expect(characters).toHaveLength(1)
    expect(characters[0]).toMatchObject({
      id: realId,
      name: '把酒御风',
      server: '梦江南',
      role_dir: ROLE_KEY
    })
    const raid = handle.db
      .prepare('SELECT character_id FROM raids WHERE id = ?')
      .get(raidId) as { character_id: number }
    expect(raid.character_id).toBe(realId)
    const account = handle.db
      .prepare('SELECT character_name FROM raid_accounts WHERE raid_id = ?')
      .get(raidId) as { character_name: string }
    expect(account.character_name).toBe('把酒御风')
    const placeholderGone = handle.db
      .prepare('SELECT 1 AS hit FROM characters WHERE id = ?')
      .get(placeholderId)
    expect(placeholderGone).toBeUndefined()
  })

  it('没有真名角色但有 info.jx3dat 时直接把占位角色改名', () => {
    const handle = makeDb()
    const dataDir = makeDir('jx3-role-rename-')
    writeRoleInfo(dataDir)
    const placeholderId = addCharacter(handle, GUID, '未知', ROLE_KEY)

    expect(repairPlaceholderCharacters(handle.db, dataDir)).toBe(1)
    const row = handle.db
      .prepare('SELECT name, server, role_dir FROM characters WHERE id = ?')
      .get(placeholderId) as { name: string; server: string; role_dir: string }
    expect(row).toEqual({ name: '把酒御风', server: '梦江南', role_dir: ROLE_KEY })
  })

  it('聊天入库按 guid 找真名角色，不再创建重复的 guid 角色', () => {
    const handle = makeDb()
    const realId = addCharacter(handle, '把酒御风', '梦江南', ROLE_KEY)
    const ledger = new ChatlogLedger({
      getDb: () => handle.db,
      resolveCharacter: () => ({ name: '把酒御风', server: '梦江南' })
    })
    const file = 'C:/fake/chatlog_a815af.v2.db'
    const start = 1798200000
    const signals: ChatSignal[] = [
      { kind: 'raid-start', characterKey: ROLE_KEY, file, time: start },
      {
        kind: 'raid-name',
        characterKey: ROLE_KEY,
        file,
        time: start + 60,
        dungeon: describeDungeon('25人英雄洛阳之战')
      },
      { kind: 'settle-request', characterKey: ROLE_KEY, file, time: start + 3600 },
      { kind: 'money-gain', characterKey: ROLE_KEY, file, time: start + 3660, cents: 1688800 }
    ]
    for (const signal of signals) ledger.handle(signal)

    const characters = handle.db.prepare('SELECT id, name FROM characters').all() as Array<{
      id: number
      name: string
    }>
    expect(characters).toEqual([{ id: realId, name: '把酒御风' }])
  })

  it('有 guid 时优先按 role_dir 复用已有真名角色，guid 兜底也不会新建数字角色', () => {
    const handle = makeDb()
    const realId = addCharacter(handle, '把酒御风', '梦江南', null)
    expect(
      findCharacterForChatlog(handle.db, { name: '把酒御风', server: '梦江南', characterKey: ROLE_KEY })
    ).toMatchObject({ id: realId })
    // 给真名角色补上 role_dir 后，即使本次解析失败退回 guid，也复用这条真名角色
    handle.db.prepare('UPDATE characters SET role_dir = ? WHERE id = ?').run(ROLE_KEY, realId)
    addCharacter(handle, GUID, '未知', ROLE_KEY)
    expect(
      findCharacterForChatlog(handle.db, { name: GUID, server: '未知', characterKey: ROLE_KEY })
    ).toMatchObject({ id: realId })
  })
})