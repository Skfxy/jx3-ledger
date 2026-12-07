import { app } from 'electron'
import { join } from 'node:path'
import { connectDatabase, type ConnectOptions, type DatabaseHandle } from './connect'

export type { DatabaseHandle, ConnectOptions }

/** 库文件名固定，随用户数据目录走，与安装位置无关 */
export const DB_FILE_NAME = 'jx3-ledger.db'

/** 数据库文件位置：用户数据目录下，卸载重装不丢账本 */
export function resolveDatabasePath(): string {
  return join(app.getPath('userData'), DB_FILE_NAME)
}

/** 迁移脚本目录，构建时由 electron.vite.config.ts 复制到 out/main/migrations */
export function migrationsDirectory(): string {
  return join(__dirname, 'migrations')
}

/** 打开用户数据目录下的账本库，路径规则见 specs/local-persistence */
export function openDatabase(
  filePath: string = resolveDatabasePath(),
  options: ConnectOptions = {}
): DatabaseHandle {
  return connectDatabase(filePath, migrationsDirectory(), options)
}
