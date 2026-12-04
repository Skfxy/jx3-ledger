import Database from 'better-sqlite3'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { loadMigrationsFromDir, runMigrations } from '@main/database/migrator'

const tempDirs: string[] = []
const openDbs: Database.Database[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-test-'))
  tempDirs.push(dir)
  return dir
}

function writeMigration(dir: string, fileName: string, sql: string): void {
  writeFileSync(join(dir, fileName), sql, 'utf-8')
}

function openTempDb(): Database.Database {
  const db = new Database(join(makeTempDir(), 'test.db'))
  openDbs.push(db)
  return db
}

function listTables(db: Database.Database): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as Array<{ name: string }>
  return rows.map((r) => r.name)
}

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const SIMPLE_MIGRATION = `
CREATE TABLE IF NOT EXISTS demo_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL
);
`

describe('loadMigrationsFromDir', () => {
  it('按文件名升序返回迁移清单', () => {
    const dir = makeTempDir()
    writeMigration(dir, '002_second.sql', 'SELECT 1;')
    writeMigration(dir, '001_first.sql', 'SELECT 1;')
    writeMigration(dir, 'notes.txt', '忽略非 sql 文件')

    const migrations = loadMigrationsFromDir(dir)

    expect(migrations.map((m) => m.version)).toEqual(['001_first', '002_second'])
  })
})

describe('runMigrations', () => {
  it('空库执行后建出迁移表与业务表', () => {
    const dir = makeTempDir()
    writeMigration(dir, '001_demo.sql', SIMPLE_MIGRATION)
    const db = openTempDb()

    const result = runMigrations(db, loadMigrationsFromDir(dir))

    expect(result.appliedVersions).toEqual(['001_demo'])
    expect(listTables(db)).toContain('demo_items')
    expect(listTables(db)).toContain('schema_migrations')
  })

  it('迁移失败时回滚该条且不记录版本', () => {
    const dir = makeTempDir()
    writeMigration(
      dir,
      '001_broken.sql',
      'CREATE TABLE ok_table (id INTEGER); INSERT INTO missing_table VALUES (1);'
    )
    const db = openTempDb()

    expect(() => runMigrations(db, loadMigrationsFromDir(dir))).toThrow()

    const versions = (
      db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>
    ).map((r) => r.version)
    expect(versions).not.toContain('001_broken')
    expect(listTables(db)).not.toContain('ok_table')
  })

  it('重复执行同一批迁移不产生新执行记录', () => {
    const dir = makeTempDir()
    writeMigration(dir, '001_demo.sql', SIMPLE_MIGRATION)
    const db = openTempDb()
    const migrations = loadMigrationsFromDir(dir)

    const first = runMigrations(db, migrations)
    const second = runMigrations(db, migrations)

    expect(first.appliedCount).toBe(1)
    expect(second.appliedCount).toBe(0)
    expect(listTables(db)).toContain('demo_items')
  })

  it('新增更高版本迁移时只执行新增部分并保留已有数据', () => {
    const dir = makeTempDir()
    writeMigration(dir, '001_demo.sql', SIMPLE_MIGRATION)
    const db = openTempDb()
    runMigrations(db, loadMigrationsFromDir(dir))
    db.prepare('INSERT INTO demo_items (name) VALUES (?)').run('保留我')

    writeMigration(dir, '002_add_column.sql', 'ALTER TABLE demo_items ADD COLUMN note TEXT;')
    const result = runMigrations(db, loadMigrationsFromDir(dir))

    expect(result.appliedVersions).toEqual(['002_add_column'])
    const row = db.prepare('SELECT name FROM demo_items').get() as { name: string }
    expect(row.name).toBe('保留我')
  })
})
