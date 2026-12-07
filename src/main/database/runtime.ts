import { existsSync } from 'node:fs'
import type { DatabaseStatus } from '@shared/types'
import { openDatabase, resolveDatabasePath, type DatabaseHandle } from './index'

let handle: DatabaseHandle | null = null
let status: DatabaseStatus = { state: 'absent', error: null }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 按"是否已配置游戏目录"决定怎么开库：
 * - 已配置：正常建库 / 跑迁移，可写
 * - 未配置且库已存在：只读打开，历史账本照样能看（FR-00 未配置状态）
 * - 未配置且库不存在：刻意不创建，state = absent
 *
 * 失败只记录状态，不抛出、不退出进程——主窗口要能起来并把错误显示给用户，而不是白屏。
 */
function open(configured: boolean): DatabaseStatus {
  const file = resolveDatabasePath()

  if (!configured) {
    if (!existsSync(file)) return { state: 'absent', error: null }
    try {
      handle = openDatabase(file, { existingOnly: true })
      return { state: 'readonly', error: null }
    } catch (error) {
      console.error('[database] 只读打开失败:', error)
      return { state: 'error', error: errorMessage(error) }
    }
  }

  try {
    handle = openDatabase(file)
    return { state: 'ready', error: null }
  } catch (error) {
    console.error('[database] 初始化失败:', error)
    return { state: 'error', error: errorMessage(error) }
  }
}

/**
 * 初始化（或按最新配置重开）数据库。
 * 幂等：启动时调一次，用户配好目录后再调一次即可，不需要重启。
 */
export function initDatabase(configured: boolean): DatabaseStatus {
  closeDatabase()
  status = open(configured)
  return status
}

export function getDatabaseStatus(): DatabaseStatus {
  return status
}

/** 供后续 repository 层取连接；未就绪时返回 null 而不是抛错 */
export function getDatabaseHandle(): DatabaseHandle | null {
  return handle
}

export function closeDatabase(): void {
  handle?.close()
  handle = null
  status = { state: 'absent', error: null }
}
