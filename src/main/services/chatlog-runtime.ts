import type Database from 'better-sqlite3'
import { plainName, presenceDbPath, readPresence } from '@main/services/character-presence'
import { ChatlogLedger } from '@main/services/chatlog-ledger'
import type { ChatlogCharacter } from '@main/services/chatlog-ledger'
import { ChatlogWatcher } from '@main/services/chatlog-watcher'
import { logError } from '@main/services/logger'

/**
 * 聊天记录补账的装配层：把「监听器 + 入库器 + 角色档案」粘起来交给主进程。
 *
 * 角色名不靠猜：账号级的 `dungeon_stat.v3.db` 里有 `guid → name / server`，
 * 拿不到（用户没装茗伊角色统计）就退回用 guid 当名字，账照样能记，只是列表上不好看。
 */

export interface ChatlogIngestOptions {
  dataDir: string
  getDb: () => Database.Database | null
  /** 有新账落地时回调（主进程用它通知界面刷新） */
  onLedgerChanged: () => void
  onError?: (message: string) => void
  pollMs?: number
}

export interface ChatlogIngestHandle {
  stop: () => void
  /** 手动补一次（测试与"立即补账"按钮用） */
  pollOnce: () => number
}

export function startChatlogIngest(options: ChatlogIngestOptions): ChatlogIngestHandle {
  let index = new Map<string, ChatlogCharacter>()
  let loadedAt = 0

  const loadCharacters = (): void => {
    const dbFile = presenceDbPath(options.dataDir)
    if (!dbFile) return
    const rows = readPresence(dbFile)
    if (rows.length === 0) return
    index = new Map(
      rows.map((row) => [row.guid, { name: plainName(row), server: row.server || '未知' }])
    )
    loadedAt = Date.now()
  }

  loadCharacters()

  const resolveCharacter = (characterKey: string): ChatlogCharacter | null => {
    const guid = characterKey.split('@')[0] ?? characterKey
    const hit = index.get(guid)
    if (hit) return hit
    // 新角色第一次出现时补读一次；5 分钟内不要反复读盘
    if (Date.now() - loadedAt > 5 * 60 * 1000) {
      loadCharacters()
      const retried = index.get(guid)
      if (retried) return retried
    }
    return null
  }

  const ledger = new ChatlogLedger({
    getDb: options.getDb,
    resolveCharacter,
    fallbackDungeonName: '未知副本（聊天记录）'
  })

  const watcher = new ChatlogWatcher({
    pollMs: options.pollMs,
    onSignal: (signal) => {
      try {
        const outcome = ledger.handle(signal)
        if (outcome.action !== 'skipped') options.onLedgerChanged()
      } catch (error) {
        logError('chatlog-ingest', error)
        options.onError?.(String(error))
      }
    },
    onError: (message) => {
      logError('chatlog-watch', new Error(message))
      options.onError?.(message)
    }
  })

  watcher.start(options.dataDir)

  return {
    stop: () => watcher.stop(),
    pollOnce: () => watcher.pollOnce()
  }
}
