import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import {
  isGoldColumn,
  parseRoleStatGold,
  readCharacterGoldFromGame,
  syncCharacterGoldForGuid,
  syncCharacterGoldFromGame
} from '@main/services/role-gold-sync'

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeDb(): DatabaseHandle {
  const dir = makeTempDir('jx3-gold-sync-')
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

function encodeString(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8')
  const head = Buffer.alloc(3)
  head.write('s', 0, 'ascii')
  head.writeUInt16LE(bytes.length, 1)
  return Buffer.concat([head, bytes])
}

function encodeNumber(value: number): Buffer {
  const result = Buffer.alloc(9)
  result.write('n', 0, 'ascii')
  result.writeDoubleLE(value, 1)
  return result
}

function encodeTable(entries: Array<[string, Buffer]>): Buffer {
  const head = Buffer.alloc(3)
  head.write('t', 0, 'ascii')
  head.writeUInt16LE(entries.length, 1)
  const parts = [head]
  for (const [key, value] of entries) parts.push(encodeString(key), value)
  return Buffer.concat(parts)
}

function makeRoleStatValue(guid: string, nGold: number, nSilver: number, nCopper: number): Buffer {
  return encodeTable([
    ['v', encodeString('')],
    [
      'd',
      encodeTable([
        ['guid', encodeString(guid)],
        [
          'money',
          encodeTable([
            ['nGold', encodeNumber(nGold)],
            ['nSilver', encodeNumber(nSilver)],
            ['nCopper', encodeNumber(nCopper)]
          ])
        ]
      ])
    ]
  ])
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

describe('茗伊金币自动读取（结构探测）', () => {
  it('识别金币列名但排除装备分/变化量', () => {
    expect(isGoldColumn('gold')).toBe(true)
    expect(isGoldColumn('current_money')).toBe(true)
    expect(isGoldColumn('金币')).toBe(true)
    expect(isGoldColumn('equip_score')).toBe(false)
    expect(isGoldColumn('gold_change')).toBe(false)
  })

  it('从角色统计 SQLite 中按 guid 与角色名同步金币，不改计入开关', () => {
    const handle = makeDb()
    const info = handle.db
      .prepare(
        "INSERT INTO characters (name, server, role_dir, gold_included) VALUES ('叶无念', '梦江南', '4323@zhcn_hd', 0)"
      )
      .run()
    const id = Number(info.lastInsertRowid)

    const dataDir = makeTempDir('jx3-my-data-')
    const roleDir = join(dataDir, '!all-users@zhcn_hd', 'userdata', 'role_statistics')
    mkdirSync(roleDir, { recursive: true })
    const gameDb = new Database(join(roleDir, 'role_statistics.db'))
    gameDb.exec(`
      CREATE TABLE RoleGold (guid TEXT, name TEXT, server TEXT, gold INTEGER, time INTEGER);
      INSERT INTO RoleGold VALUES ('4323', '叶无念', '梦江南', 56789, 100);
    `)
    gameDb.close()

    expect(syncCharacterGoldFromGame(handle.db, dataDir)).toBe(1)
    const row = handle.db
      .prepare('SELECT gold, gold_included, gold_updated_at FROM characters WHERE id = ?')
      .get(id) as { gold: number; gold_included: number; gold_updated_at: string | null }
    expect(row.gold).toBe(56789)
    expect(row.gold_included).toBe(0)
    expect(row.gold_updated_at).toBeTruthy()

    // 值未变化时不重复计入变更
    expect(syncCharacterGoldFromGame(handle.db, dataDir)).toBe(0)
  })

  it('解析茗伊角色统计 tAlertTodayVal 的 money 金币（金/银/铜）', () => {
    const value = makeRoleStatValue('432345564259376294', 455030, 97, 73)
    expect(parseRoleStatGold(value)).toEqual({ guid: '432345564259376294', gold: 455030 })
    // 损坏/截断的数据不能抛错，也不能猜值
    expect(parseRoleStatGold(Buffer.from('not-a-lua-value'))).toBeNull()
    expect(parseRoleStatGold(value.subarray(0, 20))).toBeNull()
  })

  it('从角色 userdata.db 的 tAlertTodayVal 自动同步金币，并支持在线单角色刷新', () => {
    const handle = makeDb()
    const info = handle.db
      .prepare(
        "INSERT INTO characters (name, server, role_dir, gold_included) VALUES ('叶无念', '梦江南', '432345564259376294@zhcn_hd', 1)"
      )
      .run()
    const id = Number(info.lastInsertRowid)

    const dataDir = makeTempDir('jx3-my-data-userdata-')
    const userdataDir = join(dataDir, '432345564259376294@zhcn_hd', 'userdata')
    mkdirSync(userdataDir, { recursive: true })
    const gameDb = new Database(join(userdataDir, 'userdata.db'))
    gameDb.exec('CREATE TABLE data (key NVARCHAR(256), value BLOB);')
    gameDb
      .prepare('INSERT INTO data (key, value) VALUES (?, ?)')
      .run(
        'MY_RoleStatistics_RoleStat.tAlertTodayVal',
        makeRoleStatValue('432345564259376294', 455030, 97, 73)
      )
    gameDb
      .prepare('INSERT INTO data (key, value) VALUES (?, ?)')
      .run('MY_ChatSwitch.tChannelCount', Buffer.from('garbage'))
    gameDb.close()

    expect(syncCharacterGoldFromGame(handle.db, dataDir)).toBe(1)
    const row = handle.db
      .prepare('SELECT gold, gold_included, gold_updated_at FROM characters WHERE id = ?')
      .get(id) as { gold: number; gold_included: number; gold_updated_at: string | null }
    expect(row.gold).toBe(455030)
    expect(row.gold_included).toBe(1)
    expect(row.gold_updated_at).toBeTruthy()

    expect(readCharacterGoldFromGame(dataDir, '432345564259376294')).toBe(455030)
    expect(syncCharacterGoldForGuid(handle.db, dataDir, '432345564259376294')).toBe(0)
  })

  it('没有可识别的金币表或没有游戏目录时返回 0，不破坏现有金币', () => {
    const handle = makeDb()
    handle.db
      .prepare("INSERT INTO characters (name, server, gold) VALUES ('叶无念', '梦江南', 999)")
      .run()
    expect(syncCharacterGoldFromGame(handle.db, join(tmpdir(), 'no-such-jx3-dir-xyz'))).toBe(0)
    const row = handle.db.prepare('SELECT gold FROM characters').get() as { gold: number }
    expect(row.gold).toBe(999)

    const dataDir = makeTempDir('jx3-my-data-empty-')
    const roleDir = join(dataDir, '!all-users@zhcn_hd', 'userdata', 'role_statistics')
    mkdirSync(roleDir, { recursive: true })
    const gameDb = new Database(join(roleDir, 'dungeon_stat.v3.db'))
    gameDb.exec('CREATE TABLE DungeonInfo (guid TEXT, equip_score INTEGER);')
    gameDb.close()
    expect(syncCharacterGoldFromGame(handle.db, dataDir)).toBe(0)
  })
})