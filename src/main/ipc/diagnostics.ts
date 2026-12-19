import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { ChatlogDiagnostics } from '@shared/types'

/**
 * 流水线诊断 IPC：只读返回聊天记账的计数。
 * 实际数据由主进程在装配时通过 provider 注入（没配置游戏目录时返回空闲态）。
 */

export function emptyChatlogDiagnostics(): ChatlogDiagnostics {
  return {
    running: false,
    polls: 0,
    filesRead: 0,
    rowsRead: 0,
    signals: 0,
    watchWakes: 0,
    unstable: 0,
    applied: 0,
    skippedByReason: {},
    lastSignalAt: null,
    lastError: null,
    lastErrorAt: null
  }
}

let provider: () => ChatlogDiagnostics = emptyChatlogDiagnostics

export function setChatlogDiagnosticsProvider(fn: () => ChatlogDiagnostics): void {
  provider = fn
}

export function registerDiagnosticsIpc(): void {
  ipcMain.handle(IPC.DIAGNOSTICS_CHATLOG, () => provider())
}