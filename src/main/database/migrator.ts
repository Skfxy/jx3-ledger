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
 * 逐条执行尚未应用过的迁移，每条包在独立事务里。
 * 中途失败会回滚当前条并抛出，已成功的历史版本保留。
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

  return { appliedCount: appliedVersions.length, appliedVersions }
}
