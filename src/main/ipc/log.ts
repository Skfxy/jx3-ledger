import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { ErrorLogInfo, ErrorReportInput } from '@shared/types'
import { getLogDir, listLogs, logError } from '@main/services/logger'

/**
 * 错误日志 IPC。
 *
 * 渲染层出了错（Vue 渲染异常、未捕获的 Promise、按钮点击后的失败）都往这里报一条，
 * 主进程落盘并把路径回传——界面上就能直接告诉用户"日志在哪个文件"。
 */

function parseInput(input: unknown): ErrorReportInput | null {
  if (typeof input !== 'object' || input === null) return null
  const record = input as Record<string, unknown>
  if (typeof record.scope !== 'string' || typeof record.message !== 'string') return null
  return {
    scope: record.scope.slice(0, 60),
    message: record.message.slice(0, 4000),
    stack: typeof record.stack === 'string' ? record.stack.slice(0, 8000) : undefined,
    extra:
      typeof record.extra === 'object' && record.extra !== null
        ? (record.extra as Record<string, unknown>)
        : undefined
  }
}

export function registerLogIpc(): void {
  ipcMain.handle(IPC.LOG_REPORT, (_event, input: unknown): { ok: boolean; path: string | null } => {
    const parsed = parseInput(input)
    if (!parsed) return { ok: false, path: null }

    const error = new Error(parsed.message)
    error.name = 'RendererError'
    if (parsed.stack) error.stack = parsed.stack
    const path = logError(parsed.scope, error, parsed.extra)
    return { ok: path !== null, path }
  })

  ipcMain.handle(IPC.LOG_GET_INFO, (): ErrorLogInfo => ({ dir: getLogDir(), files: listLogs(5) }))
}
