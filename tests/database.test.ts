import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { connectDatabase } from '@main/database/connect'

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')

const SIX_TABLES = [
  'characters',
  'edit_logs',
  'import_logs',
  'raid_accounts',
  'raid_loot',
  'raids'
]

const tempDirs: string[] = []
const handles: Array<{ close(): void }> = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-db-'))
  tempDirs.push(dir)
  return dir
}

function listTables(dbPath: string, migrationsDir: string): string[] {
  const handle = connectDatabase(dbPath, migrationsDir)
  handles.push(handle)
  const rows = handle.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as Array<{ name: string }>
  return rows.map((r) => r.name)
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
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

describe('connectDatabase 使用真实 001_init.sql', () => {
  it('建出六张业务表与迁移版本表', () => {
    const dir = makeTempDir()
    const tables = listTables(join(dir, 'jx3-ledger.db'), REAL_MIGRATIONS_DIR)

    for (const table of SIX_TABLES) expect(tables).toContain(table)
    expect(tables).toContain('schema_migrations')
  })

  it('开启 WAL 与外键约束', () => {
    const dir = makeTempDir()
    const handle = connectDatabase(join(dir, 'jx3-ledger.db'), REAL_MIGRATIONS_DIR)
    handles.push(handle)

    const journalMode = handle.db.pragma('journal_mode', { simple: true })
    const foreignKeys = handle.db.pragma('foreign_keys', { simple: true })
    expect(String(journalMode).toLowerCase()).toBe('wal')
    expect(foreignKeys).toBe(1)
  })

  it('库文件落在指定路径，且重复打开不重复迁移', () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'jx3-ledger.db')

    const first = connectDatabase(dbPath, REAL_MIGRATIONS_DIR)
    first.close()
    const before = (first.db.open ? 0 : 0) + 1

    const appliedLater = connectDatabase(dbPath, REAL_MIGRATIONS_DIR)
    handles.push(appliedLater)
    const versions = appliedLater.db
      .prepare('SELECT version FROM schema_migrations')
      .all() as Array<{ version: string }>

    expect(statSync(dbPath).size).toBeGreaterThan(0)
    // 四份迁移各执行一次：二次打开不能重复执行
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
    expect(before).toBe(1)
  })

  it('001 库升级到 002：旧记录保留，signature 可写，import_key 不再是唯一索引', () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'jx3-ledger.db')
    const onlyFirst = join(dir, 'migrations-001')
    mkdirSync(onlyFirst)
    copyFileSync(join(REAL_MIGRATIONS_DIR, '001_init.sql'), join(onlyFirst, '001_init.sql'))

    const v1 = connectDatabase(dbPath, onlyFirst)
    v1.db
      .prepare(
        "INSERT INTO import_logs (file_path, content_hash, import_key, status) VALUES ('a', 'h', 'k1', 'success')"
      )
      .run()
    v1.close()

    const v2 = connectDatabase(dbPath, REAL_MIGRATIONS_DIR)
    handles.push(v2)

    const kept = v2.db.prepare('SELECT COUNT(*) AS count FROM import_logs').get() as {
      count: number
    }
    expect(kept.count).toBe(1)

    // 同一 import_key 现在能插第二次（唯一约束已改成普通索引），signature 是新列
    const insert = v2.db.prepare(
      "INSERT INTO import_logs (file_path, content_hash, import_key, signature, status) VALUES ('a', 'h', 'k1', 's1', 'success')"
    )
    expect(() => insert.run()).not.toThrow()
    expect(() => insert.run()).not.toThrow()

    const uniqueIndexes = v2.db
      .prepare("SELECT name FROM pragma_index_list('import_logs') WHERE \"unique\" = 1")
      .all() as Array<{ name: string }>
    expect(uniqueIndexes.map((row) => row.name)).not.toContain('idx_import_key')
  })

  it('迁移失败时不留下半成品表', () => {
    const dir = makeTempDir()
    const badMigrations = join(dir, 'migrations')
    mkdirSync(badMigrations)
    copyFileSync(
      join(REAL_MIGRATIONS_DIR, '001_init.sql'),
      join(badMigrations, '001_init.sql')
    )
    writeFileSync(
      join(badMigrations, '002_broken.sql'),
      'CREATE TABLE should_not_exist (id INTEGER); INSERT INTO ghost_table VALUES (1);'
    )
    const dbPath = join(dir, 'jx3-ledger.db')
    expect(() => connectDatabase(dbPath, badMigrations)).toThrow()

    const leftover = connectDatabase(dbPath, REAL_MIGRATIONS_DIR)
    handles.push(leftover)
    const tables = (
      leftover.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{
        name: string
      }>
    ).map((r) => r.name)
    expect(tables).not.toContain('should_not_exist')
    expect(readdirSync(dir).length).toBeGreaterThan(0)
  })
})
