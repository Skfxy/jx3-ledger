import type { DatabaseStatus } from '@shared/types'
import { openDatabase, type DatabaseHandle } from './index'

let handle: DatabaseHandle | null = null
let status: DatabaseStatus = { ready: false, error: null }

/**
 * 初始化数据库。失败只记录状态，不抛出、不退出进程——
 * 主窗口要能起来并把错误显示给用户，而不是白屏。
 */
export function initDatabase(): DatabaseStatus {
  if (handle) return status
  try {
    handle = openDatabase()
    status = { ready: true, error: null }
  } catch (error) {
    status = { ready: false, error: error instanceof Error ? error.message : String(error) }
    // 降级路径必须留下现场：窗口里只显示一句话，具体堆栈要能在控制台看到
    console.error('[database] 初始化失败:', error)
  }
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
  status = { ready: false, error: null }
}
