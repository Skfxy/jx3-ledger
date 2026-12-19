import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'

export interface Migration {
  /** 版本号，取自文件名去掉 .sql，例如 001_init */
  version: string
  sql: string
}

export interface MigrationResult {
  appliedCount: number
  appliedVersions: string[]
}

const MIGRATION_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
`

/**
 * 读取迁移目录下的 .sql 文件，按文件名升序返回。
 * 迁移文件不得自带 BEGIN/COMMIT，执行器会在事务中运行它们。
 */
export function loadMigrationsFromDir(dir: string): Migration[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => ({
      version: file.replace(/\.sql$/, ''),
      sql: readFileSync(join(dir, file), 'utf-8')
    }))
}

/**
 * 历史库里 characters 表缺列的自愈。
 *
 * 早期开发版的 001_init 建的 characters 只有 id/name/server/created_at/updated_at，
 * 后来给 001 补了 school / school_confirmed / role_dir / note，但 001 用的是
 * `CREATE TABLE IF NOT EXISTS`——老库不会再执行，002~005 也没补这几列。
 * 结果真机旧库上 settle 报 `table characters has no column named school`，一场都记不上。
 *
 * SQLite 不支持 `ADD COLUMN IF NOT EXISTS`，这里用 PRAGMA 查一遍缺哪列补哪列；
 * 新库（001 已建全）走这里什么都不做，不会破坏测试里的迁移版本序列。
 */
const CHARACTER_COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: 'school', ddl: 'TEXT' },
  { name: 'school_confirmed', ddl: 'INTEGER NOT NULL DEFAULT 0' },
  { name: 'role_dir', ddl: 'TEXT' },
  { name: 'note', ddl: 'TEXT' }
]

export function repairSchemaDrift(db: Database): void {
  const hasCharacters = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'characters'")
    .get()
  if (!hasCharacters) return

  const existing = new Set(
    (db.prepare('PRAGMA table_info(characters)').all() as Array<{ name: string }>).map(
      (column) => column.name
    )
  )
  for (const column of CHARACTER_COLUMNS) {
    if (existing.has(column.name)) continue
    db.exec(`ALTER TABLE characters ADD COLUMN ${column.name} ${column.ddl}`)
  }
}

/**
 * 逐条执行尚未应用过的迁移，每条包在独立事务里。
 * 中途失败会回滚当前条并抛出，已成功的历史版本保留。
 * 迁移跑完后做一次历史表缺列自愈（见 repairSchemaDrift）。
 */
export function runMigrations(db: Database, migrations: Migration[]): MigrationResult {
  db.exec(MIGRATION_TABLE)

  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map(
      (row) => row.version
    )
  )
  const recordVersion = db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
  const appliedVersions: string[] = []

  for (const migration of migrations) {
    if (applied.has(migration.version)) continue

    const apply = db.transaction(() => {
      db.exec(migration.sql)
      recordVersion.run(migration.version, new Date().toISOString())
    })
    apply()
    appliedVersions.push(migration.version)
  }

  db.transaction(() => repairSchemaDrift(db))()

  return { appliedCount: appliedVersions.length, appliedVersions }
}
