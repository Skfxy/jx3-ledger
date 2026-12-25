import { emptyChatlogDiagnostics, setChatlogDiagnosticsProvider } from '@main/ipc/diagnostics'
import { notifyLedgerChanged } from '@main/ipc/ledger'
import { startPresenceWatcher, stopPresenceWatcher } from '@main/ipc/presence'
import { getDatabaseHandle } from '@main/database/runtime'
import { handleAutoRecorded } from '@main/services/auto-record-notify'
import { startChatlogIngest, stopChatlogIngest } from '@main/services/chatlog-runtime'
import type { ChatlogIngestHandle } from '@main/services/chatlog-runtime'
import { startSchoolSync } from '@main/services/character-school-sync'
import type { SchoolSyncHandle } from '@main/services/character-school-sync'
import { repairPlaceholderCharacters } from '@main/services/character-repair'
import { logError } from '@main/services/logger'

/**
 * 采集层生命周期统一入口。
 *
 * 之前聊天监听只在应用启动时挂载，用户在设置页保存目录后只启动了角色轮询，
 * 导致「保存目录 → 直接进本 → 打完退出」整晚没有读聊天库。所有启动/切换/清理
 * 现在都走这里，保证聊天监听、角色轮询、心法同步同生同灭。
 */

let activeDataDir: string | null = null
let chatlogIngest: ChatlogIngestHandle | null = null
let schoolSync: SchoolSyncHandle | null = null

export function isCollectorsRunning(): boolean {
  return chatlogIngest !== null
}

export function startCollectors(dataDir: string): void {
  stopCollectors()
  activeDataDir = dataDir

  // 先把历史上用 guid 当角色名的占位角色并回真名角色，再启动聊天补账
  const db = getDatabaseHandle()?.db
  if (db) {
    try {
      if (repairPlaceholderCharacters(db, dataDir) > 0) notifyLedgerChanged()
    } catch (error) {
      logError('character-repair', error)
    }
  }

  schoolSync = startSchoolSync({
    dataDir,
    getDb: () => getDatabaseHandle()?.db ?? null,
    onChanged: () => notifyLedgerChanged()
  })

  chatlogIngest = startChatlogIngest({
    dataDir,
    getDb: () => getDatabaseHandle()?.db ?? null,
    onLedgerChanged: () => {
      notifyLedgerChanged()
      // 补账可能刚建出新角色：立刻用在场库里的 force 给它预填心法
      schoolSync?.syncNow()
    },
    onAutoRecorded: (payload) => handleAutoRecorded(payload)
  })
  setChatlogDiagnosticsProvider(
    () => chatlogIngest?.diagnostics() ?? emptyChatlogDiagnostics()
  )

  // 当前登录角色：参考 JX3TNT，用游戏进程 + SG#data + info.jx3dat + MY 日志判定
  startPresenceWatcher(dataDir)
}

export function stopCollectors(): void {
  stopPresenceWatcher()
  stopChatlogIngest()
  chatlogIngest = null
  schoolSync?.stop()
  schoolSync = null
  activeDataDir = null
  setChatlogDiagnosticsProvider(() => emptyChatlogDiagnostics())
}

/**
 * 强制补扫聊天库。监听意外不在但目录仍记着时先重新拉起再扫，
 * 不再像以前那样 `chatlogIngest?.pollOnce(true)` 静默变成空操作。
 */
export function forceChatlogPoll(force = true): number {
  if (!chatlogIngest && activeDataDir) {
    startCollectors(activeDataDir)
  }
  if (!chatlogIngest) return 0
  try {
    return chatlogIngest.pollOnce(force)
  } catch (error) {
    logError('chatlog-ingest', error)
    return 0
  }
}