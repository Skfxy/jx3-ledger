import { BrowserWindow, ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { CurrentRoleInfo } from '@shared/types'
import { getDatabaseHandle } from '@main/database/runtime'
import { syncCurrentRoleCharacter } from '@main/services/character-school-sync'
import { syncCharacterGoldForGuid, syncCharacterGoldFromGame } from '@main/services/role-gold-sync'
import { getCurrentRoleInfo, startCurrentRoleWatcher, stopCurrentRoleWatcher } from '@main/services/current-role-runtime'
import { logError } from '@main/services/logger'
import { refreshTraySummary, notifyRoleDetected } from '@main/services/tray'
import { notifyLedgerChanged } from '@main/ipc/ledger'

/**
 * 当前登录角色 IPC 与推送。
 *
 * 变化时同时刷新所有窗口（主窗口 + 悬浮球）与托盘提示，保证三处显示的永远是同一个角色。
 */

/** 只对"换了角色"提示一次，进副本导致 inDungeon 变化不重复弹气泡 */
let lastNotifiedGuid: string | null = null

/** 在线期间每 15 秒刷新当前角色背包金币（只读该角色自己的 userdata.db，开销很小） */
const GOLD_SYNC_POLL_MS = 15_000
let goldSyncTimer: NodeJS.Timeout | null = null

export function registerPresenceIpc(): void {
  ipcMain.handle(IPC.PRESENCE_CURRENT, (): CurrentRoleInfo | null => getCurrentRoleInfo())
}

export function broadcastPresence(role: CurrentRoleInfo | null): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(IPC.PRESENCE_CHANGED, role)
  }
}

/** 配置好游戏目录后启动角色轮询；onChange 里统一广播 */
export function startPresenceWatcher(dataDir: string): void {
  lastNotifiedGuid = null
  if (goldSyncTimer) {
    clearInterval(goldSyncTimer)
    goldSyncTimer = null
  }
  goldSyncTimer = setInterval(() => {
    const role = getCurrentRoleInfo()
    if (!role?.guid) return
    const db = getDatabaseHandle()?.db
    if (!db) return
    try {
      if (syncCharacterGoldForGuid(db, dataDir, role.guid) > 0) notifyLedgerChanged()
    } catch (error) {
      logError('presence-gold-sync', error)
    }
  }, GOLD_SYNC_POLL_MS)
  goldSyncTimer.unref?.()
  startCurrentRoleWatcher({
    dataDir,
    onChange: (detected) => {
      let role = detected
      if (role) {
        const db = getDatabaseHandle()?.db
        if (db) {
          try {
            // 监听到的当前角色立刻同步进账本角色表，并自动适配心法
            const synced = syncCurrentRoleCharacter(db, dataDir, role)
            if (synced) {
              if (!role.school && synced.school) role = { ...role, school: synced.school }
              if (!role.schoolHint && synced.schoolHint) {
                role = { ...role, schoolHint: synced.schoolHint }
              }
              if (synced.created || synced.schoolChanged || synced.schoolHintChanged) {
                notifyLedgerChanged()
              }
            }
            // 茗伊角色统计若提供金币字段就顺带同步；探测不到则保留手动值
            if (syncCharacterGoldFromGame(db, dataDir) > 0) notifyLedgerChanged()
          } catch (error) {
            logError('presence-sync', error)
          }
        }
      }
      broadcastPresence(role)
      refreshTraySummary()
      if (role) {
        if (role.guid !== lastNotifiedGuid) {
          lastNotifiedGuid = role.guid
          notifyRoleDetected(role)
        }
      } else {
        lastNotifiedGuid = null
      }
    }
  })
}

export function stopPresenceWatcher(): void {
  if (goldSyncTimer) {
    clearInterval(goldSyncTimer)
    goldSyncTimer = null
  }
  stopCurrentRoleWatcher()
}