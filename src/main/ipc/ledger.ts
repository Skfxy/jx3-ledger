import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { LedgerRowData, LedgerSummary } from '@shared/types'
import { getDatabaseHandle } from '@main/database/runtime'
import { getLedgerSummary, listRaids } from '@main/services/ledger-store'
import { refreshTraySummary } from '@main/services/tray'
import { getMainWindow } from '@main/window'

/**
 * 账本读取（E01-S7）。
 *
 * 只读：写入在采集层的事务里，渲染进程永远拿不到写入口。
 * 库没就绪（未配置且无历史库 / 打开失败）时返回空，不抛——界面要能正常渲染空态。
 */
export function registerLedgerIpc(): void {
  ipcMain.handle(IPC.LEDGER_LIST, (): LedgerRowData[] => {
    const db = getDatabaseHandle()?.db
    if (!db) return []
    try {
      return listRaids(db)
    } catch (error) {
      console.error('[ledger] 读取列表失败:', error)
      return []
    }
  })

  ipcMain.handle(IPC.LEDGER_SUMMARY, (): LedgerSummary => {
    const empty: LedgerSummary = { raidCount: 0, incomeTotal: 0, expenseTotal: 0, netTotal: 0 }
    const db = getDatabaseHandle()?.db
    if (!db) return empty
    try {
      return getLedgerSummary(db)
    } catch (error) {
      console.error('[ledger] 读取汇总失败:', error)
      return empty
    }
  })
}

/** 主进程导入完成后通知界面刷新；窗口还没建好时静默跳过 */
export function notifyLedgerChanged(): void {
  // 顺手刷新托盘 tooltip：它是"不打开窗口也能看见今天赚了多少"的唯一地方
  refreshTraySummary()

  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(IPC.LEDGER_CHANGED)
}
