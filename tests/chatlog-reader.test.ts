import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import {
  characterKeyOf,
  dbSignature,
  listChatDbs,
  readChatInfo,
  readChatMaxTime,
  readChatRowsSince,
  readChatRowsStable
} from '@main/services/chatlog-reader'

/** 真机库的结构（简化到我们真正读的三列 + ChatInfo） */
const SCHEMA = `
  CREATE TABLE ChatInfo(key NVARCHAR(128) PRIMARY KEY, value NVARCHAR(4096));
  CREATE TABLE ChatLog(
    hash INTEGER, type VARCHAR(64), time INTEGER,
    talker NVARCHAR(20), text NVARCHAR(400), msg NVARCHAR(4000),
    PRIMARY KEY(time, hash)
  );
`

const roots: string[] = []

function makeDataDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'jx3-chatlog-'))
  roots.push(root)
  return root
}

function makeDb(file: string, rows: Array<{ hash: number; type: string; time: number; text: string }>): void {
  mkdirSync(join(file, '..'), { recursive: true })
  const db = new Database(file)
  db.exec(SCHEMA)
  const insert = db.prepare(
    'INSERT INTO ChatLog(hash, type, time, talker, text, msg) VALUES (?, ?, ?, ?, ?, ?)'
  )
  for (const row of rows) insert.run(row.hash, row.type, row.time, '', row.text, row.text)
  const info = db.prepare('INSERT INTO ChatInfo(key, value) VALUES (?, ?)')
  info.run('version', '"2"')
  info.run('user_global_id', '"432345564259376294"')
  db.close()
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('listChatDbs', () => {
  it('只认 <角色>/userdata/chat_log/*.v2.db', () => {
    const dataDir = makeDataDir()
    const key = '432345564259376294@zhcn_hd'
    const file = join(dataDir, key, 'userdata', 'chat_log', 'chatlog_beb1fc.v2.db')
    makeDb(file, [{ hash: 1, type: 'MSG_SYS', time: 100, text: 'x' }])
    // 同名但不是聊天库，应当被排除
    makeDb(join(dataDir, key, 'userdata', 'chat_log', 'other.db'), [])

    const refs = listChatDbs(dataDir)
    expect(refs).toHaveLength(1)
    expect(refs[0].characterKey).toBe(key)
    expect(characterKeyOf(dataDir, refs[0].file)).toBe(key)
  })

  it('按角色过滤', () => {
    const dataDir = makeDataDir()
    makeDb(join(dataDir, 'a@zhcn_hd', 'userdata', 'chat_log', 'c1.v2.db'), [])
    makeDb(join(dataDir, 'b@zhcn_hd', 'userdata', 'chat_log', 'c2.v2.db'), [])
    expect(listChatDbs(dataDir, ['b@zhcn_hd'])).toHaveLength(1)
  })

  it('目录不存在时返回空数组而不是抛错', () => {
    expect(listChatDbs(join(tmpdir(), '不存在-的-目录-x9'))).toEqual([])
  })
})

describe('增量读取', () => {
  it('按游标只读新行，并按时间升序', () => {
    const dataDir = makeDataDir()
    const file = join(dataDir, 'k@zhcn_hd', 'userdata', 'chat_log', 'c.v2.db')
    makeDb(file, [
      { hash: 3, type: 'MSG_SYS', time: 300, text: '第三' },
      { hash: 1, type: 'MSG_ROOM', time: 100, text: '第一' },
      { hash: 2, type: 'MSG_MONEY', time: 200, text: '第二' }
    ])

    expect(readChatMaxTime(file)).toBe(300)
    expect(readChatRowsSince(file, 0).map((row) => row.text)).toEqual(['第一', '第二', '第三'])
    expect(readChatRowsSince(file, 150).map((row) => row.text)).toEqual(['第二', '第三'])
    expect(readChatRowsSince(file, 300)).toEqual([])
  })

  it('limit 生效（分页拉取用）', () => {
    const dataDir = makeDataDir()
    const file = join(dataDir, 'k@zhcn_hd', 'userdata', 'chat_log', 'c.v2.db')
    makeDb(file, [
      { hash: 1, type: 'MSG_SYS', time: 100, text: 'a' },
      { hash: 2, type: 'MSG_SYS', time: 200, text: 'b' }
    ])
    expect(readChatRowsSince(file, 0, 1)).toHaveLength(1)
  })

  it('ChatInfo 可读', () => {
    const dataDir = makeDataDir()
    const file = join(dataDir, 'k@zhcn_hd', 'userdata', 'chat_log', 'c.v2.db')
    makeDb(file, [])
    expect(readChatInfo(file).user_global_id).toBe('"432345564259376294"')
  })

  it('文件损坏时返回 0 / 空数组，不抛异常', () => {
    const dataDir = makeDataDir()
    const bad = join(dataDir, 'k@zhcn_hd', 'userdata', 'chat_log', 'bad.v2.db')
    mkdirSync(join(bad, '..'), { recursive: true })
    writeFileSync(bad, 'not a sqlite file')
    expect(readChatMaxTime(bad)).toBe(0)
    expect(readChatRowsSince(bad, 0)).toEqual([])
  })
})

describe('文件签名与稳定性校验', () => {
  it('签名由大小 + mtime 组成，文件变了签名就变', () => {
    const dataDir = makeDataDir()
    const file = join(dataDir, 'k@zhcn_hd', 'userdata', 'chat_log', 'c.v2.db')
    makeDb(file, [{ hash: 1, type: 'MSG_SYS', time: 100, text: 'a' }])
    const before = dbSignature(file)
    expect(before).not.toBe('')

    // 追加一条，文件大小/内容变了，签名必须变
    const db = new Database(file)
    db.prepare('INSERT INTO ChatLog(hash, type, time, talker, text, msg) VALUES (?, ?, ?, ?, ?, ?)').run(
      2,
      'MSG_SYS',
      200,
      '',
      'b',
      'b'
    )
    db.close()
    expect(dbSignature(file)).not.toBe(before)
    expect(dbSignature(join(dataDir, '不存在.db'))).toBe('')
  })

  it('readChatRowsStable 文件没动时 stable=true 并返回新行', () => {
    const dataDir = makeDataDir()
    const file = join(dataDir, 'k@zhcn_hd', 'userdata', 'chat_log', 'c.v2.db')
    makeDb(file, [
      { hash: 1, type: 'MSG_SYS', time: 100, text: 'a' },
      { hash: 2, type: 'MSG_SYS', time: 200, text: 'b' }
    ])
    const result = readChatRowsStable(file, 150)
    expect(result.stable).toBe(true)
    expect(result.rows.map((row) => row.text)).toEqual(['b'])
  })

  it('readChatRowsStable 文件不存在时 stable=false', () => {
    expect(readChatRowsStable(join(tmpdir(), '不存在-x9.db'), 0)).toEqual({ stable: false, rows: [] })
  })
})

