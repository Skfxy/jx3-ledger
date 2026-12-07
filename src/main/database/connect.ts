import Database from 'better-sqlite3'
import { loadMigrationsFromDir, runMigrations, type Migration } from './migrator'

export interface DatabaseHandle {
  /** 数据库文件绝对路径 */
  readonly filePath: string
  /** better-sqlite3 实例，供 repository 层复用 */
  readonly db: Database.Database
  close(): void
}

export interface ConnectOptions {
  /**
   * 只碰已存在的库：文件不存在直接抛错，不创建、不跑迁移。
   * 用于"未配置游戏目录"时保住历史账本，同时不留下一个空库。
   */
  existingOnly?: boolean
}

/**
 * 按给定文件路径打开数据库并按需跑迁移。
 * 不依赖 electron，便于在 node 环境下直接测试。
 * 失败时关闭句柄再抛出，避免留下半开连接占住文件。
 */
export function connectDatabase(
  filePath: string,
  migrationsDir: string,
  options: ConnectOptions = {}
): DatabaseHandle {
  const db = options.existingOnly
    ? new Database(filePath, { fileMustExist: true })
    : new Database(filePath)
  try {
    db.pragma('foreign_keys = ON')
    if (!options.existingOnly) {
      db.pragma('journal_mode = WAL')
      runMigrations(db, loadMigrationsFromDir(migrationsDir))
    }
  } catch (error) {
    db.close()
    throw error
  }
  return { filePath, db, close: () => db.close() }
}

/** 直接按迁移清单建库，供测试注入内存或临时迁移使用 */
export function connectDatabaseWithMigrations(
  filePath: string,
  migrations: Migration[]
): DatabaseHandle {
  const db = new Database(filePath)
  try {
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    runMigrations(db, migrations)
  } catch (error) {
    db.close()
    throw error
  }
  return { filePath, db, close: () => db.close() }
}
