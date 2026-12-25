import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { loadMigrationsFromDir, repairSchemaDrift, runMigrations } from '@main/database/migrator'

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const tempDirs: string[] = []

function makeTempDb(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-schema-repair-'))
  tempDirs.push(dir)
  const db = new Database(join(dir, 'test.db'))
  // 与 connectDatabase 一致：先切 WAL，再跑迁移（001 里的 PRAGMA 在事务里是空操作）
  db.pragma('journal_mode = WAL')
  return db
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function columnNames(db: Database.Database): string[] {
  return (db.prepare('PRAGMA table_info(characters)').all() as Array<{ name: string }>).map(
    (column) => column.name
  )
}

describe('历史库 characters 缺列自愈', () => {
  it('旧库只有 5 列且迁移版本已记满 001~005，跑迁移后会补 006~009 列，自愈补齐历史缺列', () => {
    const db = makeTempDb()
    try {
      // 复刻真机旧库：早期 001 建的 characters + 版本记录已到 005
      db.exec(`
        CREATE TABLE characters (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          server TEXT NOT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
        INSERT INTO schema_migrations (version, applied_at) VALUES
          ('001_init', '2026-09-01T00:00:00Z'),
          ('002_import_signature', '2026-09-01T00:00:00Z'),
          ('003_raid_totals_lock', '2026-09-01T00:00:00Z'),
          ('004_query_indexes', '2026-09-01T00:00:00Z'),
          ('005_chat_sources', '2026-09-01T00:00:00Z');
      `)
      expect(columnNames(db)).toEqual(['id', 'name', 'server', 'created_at', 'updated_at'])

      const result = runMigrations(db, loadMigrationsFromDir(MIGRATIONS_DIR))
      expect(result.appliedCount).toBe(4)
      expect(columnNames(db)).toEqual(
        expect.arrayContaining([
          'school',
          'school_confirmed',
          'school_hint',
          'role_dir',
          'note',
          'gold',
          'gold_included',
          'gold_updated_at',
          'gold_manual',
          'gold_snapshot_at'
        ])
      )

      // 补列后写入角色不再报错
      expect(() =>
        db
          .prepare(
            `INSERT INTO characters (name, server, school, school_confirmed, role_dir, note)
             VALUES ('陆瑾叶', '梦江南', NULL, 0, '432345564260373491@zhcn_hd', NULL)`
          )
          .run()
      ).not.toThrow()
    } finally {
      db.close()
    }
  })

  it('新库（001 已建全）自愈什么都不做', () => {
    const db = makeTempDb()
    try {
      runMigrations(db, loadMigrationsFromDir(MIGRATIONS_DIR))
      const before = columnNames(db)
      repairSchemaDrift(db)
      expect(columnNames(db)).toEqual(before)
    } finally {
      db.close()
    }
  })
})