import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearedBossCount,
  isInDungeon,
  parseDungeonIds,
  parseProgress,
  pickCurrent,
  plainName,
  presenceDbPath,
  readPresence
} from '@main/services/character-presence'

/** 真机 dungeon_stat.v3.db 的建表语句（逐字抄自 sqlite_master） */
const SCHEMA = `
CREATE TABLE DungeonInfo (
  guid NVARCHAR(20) NOT NULL,
  account NVARCHAR(255) NOT NULL,
  region NVARCHAR(20) NOT NULL,
  server NVARCHAR(20) NOT NULL,
  name NVARCHAR(20) NOT NULL,
  force INTEGER NOT NULL,
  level INTEGER NOT NULL,
  equip_score INTEGER NOT NULL,
  copy_info NVARCHAR(65535) NOT NULL,
  progress_info NVARCHAR(65535) NOT NULL,
  time INTEGER NOT NULL,
  extra TEXT NOT NULL,
  PRIMARY KEY(guid)
)
`

const roots: string[] = []

function makeDb(rows: Array<Record<string, unknown>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-presence-'))
  roots.push(dir)
  const file = join(dir, 'dungeon_stat.v3.db')
  const db = new Database(file)
  db.exec(SCHEMA)
  const insert = db.prepare(
    `INSERT INTO DungeonInfo(guid, account, region, server, name, force, level, equip_score,
                             copy_info, progress_info, time, extra)
     VALUES (@guid, @account, @region, @server, @name, @force, @level, @equip_score,
             @copy_info, @progress_info, @time, '')`
  )
  for (const row of rows) insert.run(row)
  db.close()
  return file
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('copy_info / progress_info 解析', () => {
  it('取副本 ID', () => {
    expect(parseDungeonIds('{[836]={1675}}')).toEqual([836])
    expect(parseDungeonIds('{}')).toEqual([])
    expect(parseDungeonIds('{[347]={474081},[648]={1420513},[120]={405596}}')).toEqual([
      347, 648, 120
    ])
  })

  it('取 BOSS 通关标记', () => {
    const progress = parseProgress(
      '{[518]={false,false,false,false,false,false,false},[836]={true,true,true,true,true}}'
    )
    expect(progress[518]).toHaveLength(7)
    expect(progress[836]).toEqual([true, true, true, true, true])
  })
})

describe('readPresence', () => {
  it('按时间倒序读出真机那两行', () => {
    const file = makeDb([
      {
        guid: '432345564260373491',
        account: '646101288',
        region: '电信区',
        server: '梦江南',
        name: '陆瑾叶·梦江南',
        force: 10,
        level: 50,
        equip_score: 21574,
        copy_info: '{[836]={1675}}',
        progress_info: '{[836]={true,true,true,true,true}}',
        time: 1000
      },
      {
        guid: '432345564259376294',
        account: '646101288',
        region: '电信区',
        server: '梦江南',
        name: '叶无念',
        force: 23,
        level: 50,
        equip_score: 21989,
        copy_info: '{}',
        progress_info: '{[836]={true,true,true,true,true}}',
        time: 500
      }
    ])
    const rows = readPresence(file)
    expect(rows).toHaveLength(2)
    expect(rows[0].name).toBe('陆瑾叶·梦江南')
    expect(rows[0].dungeonIds).toEqual([836])
    expect(rows[1].at).toBe(500)
  })

  it('库不存在时返回空数组', () => {
    expect(readPresence(join(tmpdir(), '没有这个库.db'))).toEqual([])
  })

  it('账号级库位置', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jx3-mydata-'))
    roots.push(dir)
    expect(presenceDbPath(dir)).toBeNull()
  })
})

describe('pickCurrent', () => {
  const row = (guid: string, at: number, copyInfo = '{}') => ({
    guid,
    account: '646101288',
    region: '电信区',
    server: '梦江南',
    name: `${guid}·梦江南`,
    force: 10,
    level: 50,
    equipScore: 21000,
    dungeonIds: parseDungeonIds(copyInfo),
    progress: parseProgress(copyInfo === '{}' ? '{}' : '{[836]={true,true}}'),
    at
  })

  it('取心跳窗口内最新的那条', () => {
    const now = 1_000_000_000
    const rows = [row('old', now / 1000 - 3600), row('new', now / 1000 - 60)]
    expect(pickCurrent(rows, now)?.guid).toBe('new')
  })

  it('全部超时则返回 null（没人上线）', () => {
    const now = 1_000_000_000
    expect(pickCurrent([row('old', now / 1000 - 3600)], now)).toBeNull()
  })

  it('单条刚更新也能认出来', () => {
    const now = 1_000_000_000
    expect(pickCurrent([row('solo', now / 1000 - 10)], now)?.guid).toBe('solo')
  })
})

describe('副本状态判定', () => {
  const base = {
    guid: 'g',
    account: 'a',
    region: '电信区',
    server: '梦江南',
    name: '陆瑾叶·梦江南',
    force: 10,
    level: 50,
    equipScore: 21574,
    at: 1000
  }

  it('在副本里 / 不在副本里', () => {
    const inRaid = {
      ...base,
      dungeonIds: [836],
      progress: { 836: [true, true, true, true, true] }
    }
    expect(isInDungeon(inRaid)).toBe(true)
    expect(clearedBossCount(inRaid)).toBe(5)
    expect(isInDungeon({ ...base, dungeonIds: [], progress: {} })).toBe(false)
  })

  it('角色名去掉区服后缀', () => {
    expect(plainName({ ...base, dungeonIds: [], progress: {} })).toBe('陆瑾叶')
  })
})
