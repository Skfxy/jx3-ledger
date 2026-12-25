import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { setCharacterGold, setCharacterGoldAuto } from '@main/services/character-gold'
import {
  clearGoldSnapshotCache,
  isGoldColumn,
  parseRoleStatGold,
  parseRoleStatSnapshot,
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

function makeRoleStatValue(
  guid: string,
  nGold: number,
  nSilver: number,
  nCopper: number,
  snapshotTime?: number
): Buffer {
  const fields: Array<[string, Buffer]> = [
    ['guid', encodeString(guid)],
    [
      'money',
      encodeTable([
        ['nGold', encodeNumber(nGold)],
        ['nSilver', encodeNumber(nSilver)],
        ['nCopper', encodeNumber(nCopper)]
      ])
    ]
  ]
  if (snapshotTime !== undefined) fields.push(['time', encodeNumber(snapshotTime)])
  return encodeTable([
    ['v', encodeString('')],
    ['d', encodeTable(fields)]
  ])
}

function writeUserdataDb(dataDir: string, guid: string, value: Buffer): string {
  const userdataDir = join(dataDir, `${guid}@zhcn_hd`, 'userdata')
  mkdirSync(userdataDir, { recursive: true })
  const file = join(userdataDir, 'userdata.db')
  const gameDb = new Database(file)
  gameDb.exec('CREATE TABLE IF NOT EXISTS data (key NVARCHAR(256), value BLOB);')
  gameDb.prepare('DELETE FROM data').run()
  gameDb
    .prepare('INSERT INTO data (key, value) VALUES (?, ?)')
    .run('MY_RoleStatistics_RoleStat.tAlertTodayVal', value)
  gameDb.close()
  return file
}

afterEach(() => {
  clearGoldSnapshotCache()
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

  it('解析并记录快照时间（d.time），没有时间字段时为 null', () => {
    const withTime = makeRoleStatValue('432345564259376294', 455030, 97, 73, 1798200072)
    expect(parseRoleStatSnapshot(withTime)).toEqual({
      guid: '432345564259376294',
      gold: 455030,
      snapshotAt: new Date(1798200072 * 1000).toISOString()
    })
    const withoutTime = makeRoleStatValue('432345564259376294', 455030, 97, 73)
    expect(parseRoleStatSnapshot(withoutTime)?.snapshotAt).toBeNull()
  })

  it('手动记录的金币不会被自动快照覆盖，恢复自动后可以重新同步', () => {
    const handle = makeDb()
    const info = handle.db
      .prepare(
        "INSERT INTO characters (name, server, role_dir) VALUES ('叶无念', '梦江南', '432345564259376294@zhcn_hd')"
      )
      .run()
    const id = Number(info.lastInsertRowid)
    const dataDir = makeTempDir('jx3-gold-manual-')
    writeUserdataDb(
      dataDir,
      '432345564259376294',
      makeRoleStatValue('432345564259376294', 500, 0, 0, 1798200000)
    )

    expect(setCharacterGold(handle.db, { characterId: id, gold: 999 }).ok).toBe(true)
    expect(syncCharacterGoldForGuid(handle.db, dataDir, '432345564259376294')).toBe(0)
    const manualRow = handle.db
      .prepare('SELECT gold, gold_manual, gold_snapshot_at FROM characters WHERE id = ?')
      .get(id) as { gold: number; gold_manual: number; gold_snapshot_at: string | null }
    expect(manualRow).toEqual({ gold: 999, gold_manual: 1, gold_snapshot_at: null })

    expect(setCharacterGoldAuto(handle.db, id).ok).toBe(true)
    clearGoldSnapshotCache()
    expect(syncCharacterGoldForGuid(handle.db, dataDir, '432345564259376294')).toBe(1)
    const autoRow = handle.db
      .prepare('SELECT gold, gold_manual, gold_snapshot_at FROM characters WHERE id = ?')
      .get(id) as { gold: number; gold_manual: number; gold_snapshot_at: string | null }
    expect(autoRow.gold).toBe(500)
    expect(autoRow.gold_manual).toBe(0)
    expect(autoRow.gold_snapshot_at).toBe(new Date(1798200000 * 1000).toISOString())
  })

  it('只有 role_dir 精确匹配 guid，不会把同一个金币写给同名或空 role_dir 角色', () => {
    const handle = makeDb()
    handle.db
      .prepare(
        "INSERT INTO characters (name, server, role_dir) VALUES ('把酒御风', '梦江南', '432345564252924137@zhcn_hd')"
      )
      .run()
    const unrelated = Number(
      handle.db
        .prepare("INSERT INTO characters (name, server, role_dir) VALUES ('同名占位', '未知', NULL)")
        .run().lastInsertRowid
    )
    const dataDir = makeTempDir('jx3-gold-strict-')
    writeUserdataDb(
      dataDir,
      '432345564252924137',
      makeRoleStatValue('432345564252924137', 52138, 3, 40, 1798200072)
    )

    expect(syncCharacterGoldFromGame(handle.db, dataDir)).toBe(1)
    const target = handle.db
      .prepare("SELECT gold FROM characters WHERE role_dir = '432345564252924137@zhcn_hd'")
      .get() as { gold: number }
    expect(target.gold).toBe(52138)
    const other = handle.db
      .prepare('SELECT gold FROM characters WHERE id = ?')
      .get(unrelated) as { gold: number }
    expect(other.gold).toBe(0)
  })

  it('同一个文件 mtime/size 未变时使用缓存；快照时间倒退不覆盖较新值', () => {
    const handle = makeDb()
    const info = handle.db
      .prepare(
        "INSERT INTO characters (name, server, role_dir) VALUES ('叶无念', '梦江南', '432345564259376294@zhcn_hd')"
      )
      .run()
    const id = Number(info.lastInsertRowid)
    const dataDir = makeTempDir('jx3-gold-cache-')
    const file = writeUserdataDb(
      dataDir,
      '432345564259376294',
      makeRoleStatValue('432345564259376294', 500, 0, 0, 1798200300)
    )
    expect(file).toBeTruthy()
    expect(readCharacterGoldFromGame(dataDir, '432345564259376294')).toBe(500)
    // 文件没变：缓存命中，连续读取结果一致
    expect(readCharacterGoldFromGame(dataDir, '432345564259376294')).toBe(500)
    expect(syncCharacterGoldForGuid(handle.db, dataDir, '432345564259376294')).toBe(1)

    // 换成更早的快照（同一文件 mtime 变了）不能倒灌覆盖较新的金币
    const older = writeUserdataDb(
      dataDir,
      '432345564259376294',
      makeRoleStatValue('432345564259376294', 400, 0, 0, 1798200000)
    )
    utimesSync(older, new Date(), new Date())
    clearGoldSnapshotCache()
    expect(syncCharacterGoldForGuid(handle.db, dataDir, '432345564259376294')).toBe(0)
    const row = handle.db.prepare('SELECT gold FROM characters WHERE id = ?').get(id) as {
      gold: number
    }
    expect(row.gold).toBe(500)
  })
})