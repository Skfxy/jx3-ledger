import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-gate-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 上句柄偶发未释放，清理失败不影响断言结论
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('未配置时开库的闸门', () => {
  it('库文件不存在时拒绝打开，且不创建文件', () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'jx3-ledger.db')

    expect(() => connectDatabase(dbPath, REAL_MIGRATIONS_DIR, { existingOnly: true })).toThrow()
    expect(existsSync(dbPath)).toBe(false)
  })

  it('库文件已存在时只读打开，历史数据可读、不重复迁移', () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'jx3-ledger.db')

    const first = connectDatabase(dbPath, REAL_MIGRATIONS_DIR)
    first.db.prepare("INSERT INTO characters (name, server) VALUES ('测试角色', '梦江南')").run()
    first.close()

    const reopened = connectDatabase(dbPath, REAL_MIGRATIONS_DIR, { existingOnly: true })
    handles.push(reopened)

    const rows = reopened.db.prepare('SELECT name FROM characters').all() as Array<{ name: string }>
    const versions = reopened.db
      .prepare('SELECT version FROM schema_migrations')
      .all() as Array<{ version: string }>

    expect(rows).toHaveLength(1)
    expect(rows[0]?.name).toBe('测试角色')
    expect(versions.map((row) => row.version)).toEqual([
      '001_init',
      '002_import_signature',
      '003_raid_totals_lock',
      '004_query_indexes',
      '005_chat_sources',
      '006_character_gold',
      '007_deleted_raids',
      '008_character_school_hint',
      '009_gold_manual_and_snapshot'
    ])
  })
})
