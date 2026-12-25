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

/** 在线期间每 15 秒检查当前角色金币快照（文件 mtime/size 未变时直接走缓存） */
const GOLD_SYNC_POLL_MS = 15_000
/** 下线/退出后等茗伊落盘再补同步一次 */
const LOGOUT_GOLD_SYNC_DELAY_MS = 4000
let goldSyncTimer: NodeJS.Timeout | null = null
let logoutGoldTimer: NodeJS.Timeout | null = null
let lastSyncedGuid: string | null = null

export function registerPresenceIpc(): void {
  ipcMain.handle(IPC.PRESENCE_CURRENT, (): CurrentRoleInfo | null => getCurrentRoleInfo())
}

export function broadcastPresence(role: CurrentRoleInfo | null): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(IPC.PRESENCE_CHANGED, role)
  }
}

function clearLogoutGoldTimer(): void {
  if (logoutGoldTimer) {
    clearTimeout(logoutGoldTimer)
    logoutGoldTimer = null
  }
}

/** 角色下线/切走后延迟补读一次，等茗伊把最后一次快照写进文件 */
function scheduleLogoutGoldSync(dataDir: string, guid: string): void {
  clearLogoutGoldTimer()
  logoutGoldTimer = setTimeout(() => {
    logoutGoldTimer = null
    const db = getDatabaseHandle()?.db
    if (!db) return
    try {
      if (syncCharacterGoldForGuid(db, dataDir, guid) > 0) notifyLedgerChanged()
    } catch (error) {
      logError('presence-gold-sync', error)
    }
  }, LOGOUT_GOLD_SYNC_DELAY_MS)
  logoutGoldTimer.unref?.()
}

/** 配置好游戏目录后启动角色轮询；onChange 里统一广播 */
export function startPresenceWatcher(dataDir: string): void {
  lastNotifiedGuid = null
  lastSyncedGuid = null
  clearLogoutGoldTimer()
  if (goldSyncTimer) {
    clearInterval(goldSyncTimer)
    goldSyncTimer = null
  }

  // 启动时对已有角色做一次快照同步；之后只有文件变化才重读
  const initialDb = getDatabaseHandle()?.db
  if (initialDb) {
    try {
      if (syncCharacterGoldFromGame(initialDb, dataDir) > 0) notifyLedgerChanged()
    } catch (error) {
      logError('presence-gold-sync', error)
    }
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
      const db = getDatabaseHandle()?.db
      if (role) {
        if (lastSyncedGuid && lastSyncedGuid !== role.guid) {
          scheduleLogoutGoldSync(dataDir, lastSyncedGuid)
        }
        lastSyncedGuid = role.guid
        clearLogoutGoldTimer()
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
            // 只读当前角色自己的快照文件；下线/退出时另有延迟补同步兜底
            if (syncCharacterGoldForGuid(db, dataDir, role.guid) > 0) notifyLedgerChanged()
          } catch (error) {
            logError('presence-sync', error)
          }
        }
      } else {
        if (lastSyncedGuid) {
          scheduleLogoutGoldSync(dataDir, lastSyncedGuid)
          lastSyncedGuid = null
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
  clearLogoutGoldTimer()
  lastSyncedGuid = null
  if (goldSyncTimer) {
    clearInterval(goldSyncTimer)
    goldSyncTimer = null
  }
  stopCurrentRoleWatcher()
}