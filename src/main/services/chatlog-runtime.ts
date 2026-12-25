import type Database from 'better-sqlite3'
import { plainName, presenceDbPath, readPresence } from '@main/services/character-presence'
import {
  isPlaceholderCharacterName,
  resolveRoleInfoFromDir
} from '@main/services/character-repair'
import { ChatlogLedger } from '@main/services/chatlog-ledger'
import type { ChatlogCharacter, ChatlogOutcome } from '@main/services/chatlog-ledger'
import { ChatlogWatcher } from '@main/services/chatlog-watcher'
import { logError } from '@main/services/logger'
import type { AutoRecordedPayload, ChatlogDiagnostics } from '@shared/types'

/**
 * 聊天记录补账的装配层：把「监听器 + 入库器 + 角色档案」粘起来交给主进程。
 *
 * 角色名不靠猜，两条来源按可信度排：
 * 1. 聊天里的身份探测（`chatlog-identity`）——「你花费」和房间广播同秒配对，或者脱敏后
 *    `talker` 里唯一还剩的真名。这是**当前登录的那个角色**，最准。
 * 2. 账号级的 `dungeon_stat.v3.db`（`guid → name / server`）——同一个账号下所有角色都在里面，
 *    分不清现在登的是谁，只作兜底。两条都拿不到就用 guid 当名字，账照样能记。
 */

export interface ChatlogIngestOptions {
  dataDir: string
  getDb: () => Database.Database | null
  /** 有新账落地时回调（主进程用它通知界面刷新） */
  onLedgerChanged: () => void
  /** 实时自动识别并新建一条账本时回调（用于成功提示） */
  onAutoRecorded?: (payload: AutoRecordedPayload) => void
  onError?: (message: string) => void
  pollMs?: number
  /** 计时注入，测试用 */
  now?: () => number
}

/** 只提示最近这段时间内发生的入账，避免补扫历史聊天记录时通知风暴 */
export const AUTO_RECORD_NOTIFY_WINDOW_MS = 120_000

/**
 * 判定一次入库结果是否应触发成功提示；命中返回通知载荷，否则返回 null。
 * 抽成纯函数便于对「旧账补扫 / 尾巴更新 / 重复提示」直接写单测。
 */
export function resolveAutoRecordedNotification(
  outcome: ChatlogOutcome,
  nowMs: number,
  notifiedRaids: ReadonlySet<number>,
  windowMs = AUTO_RECORD_NOTIFY_WINDOW_MS
): AutoRecordedPayload | null {
  if (outcome.action !== 'created') return null
  if (typeof outcome.raidId !== 'number' || notifiedRaids.has(outcome.raidId)) return null
  if (typeof outcome.eventAt !== 'number') return null
  if (nowMs - outcome.eventAt * 1000 > windowMs) return null
  return {
    raidId: outcome.raidId,
    characterName: outcome.characterName?.trim() || '未知角色',
    dungeonName: outcome.dungeonName?.trim() || '未知副本',
    recordedAt: new Date(nowMs).toISOString()
  }
}

export interface ChatlogIngestHandle {
  stop: () => void
  /** 手动补一次（测试与"立即补账"按钮用）；force 忽略文件签名全部重读 */
  pollOnce: (force?: boolean) => number
  /** 流水线诊断计数（只读，设置页展示用） */
  diagnostics: () => ChatlogDiagnostics
}

/** 当前挂着的聊天监听；主进程里同一时间只有一份 */
let activeIngest: ChatlogIngestHandle | null = null

export function isChatlogIngestRunning(): boolean {
  return activeIngest !== null
}

export function stopChatlogIngest(): void {
  activeIngest?.stop()
  activeIngest = null
}

export function startChatlogIngest(options: ChatlogIngestOptions): ChatlogIngestHandle {
  activeIngest?.stop()
  let index = new Map<string, ChatlogCharacter>()
  let loadedAt = 0
  /** 聊天里探测到的"现在登录的是谁"，优先级高于账号级档案 */
  const detected = new Map<string, ChatlogCharacter>()

  const loadCharacters = (): void => {
    loadedAt = Date.now()
    const dbFile = presenceDbPath(options.dataDir)
    if (!dbFile) return
    const rows = readPresence(dbFile)
    if (rows.length === 0) return
    index = new Map(
      rows
        .filter((row) => !isPlaceholderCharacterName(plainName(row)))
        .map((row) => [row.guid, { name: plainName(row), server: row.server || '未知' }])
    )
  }

  loadCharacters()

  const resolveCharacter = (characterKey: string): ChatlogCharacter | null => {
    const detectedHit = detected.get(characterKey)
    if (detectedHit) return detectedHit

    const guid = characterKey.split('@')[0] ?? characterKey
    // 最直接也最稳：角色自己的 info.jx3dat 就写着当前区的真名和区服
    const fromInfo = resolveRoleInfoFromDir(options.dataDir, characterKey)
    if (fromInfo) return fromInfo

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

  let running = true
  let applied = 0
  let signalsSeen = 0
  let lastSignalAt: string | null = null
  let lastError: string | null = null
  let lastErrorAt: string | null = null
  const skippedByReason: Record<string, number> = {}
  const notifiedRaids = new Set<number>()
  const nowMs = (): number => (options.now ? options.now() : Date.now())

  const recordError = (message: string, scope: string, error: unknown): void => {
    lastError = message
    lastErrorAt = new Date().toISOString()
    logError(scope, error)
    options.onError?.(message)
  }

  const watcher = new ChatlogWatcher({
    pollMs: options.pollMs,
    onSignal: (signal) => {
      try {
        signalsSeen += 1
        lastSignalAt = new Date().toISOString()
        if (signal.kind === 'identity') {
          detected.set(signal.characterKey, {
            name: signal.self.name,
            server: signal.self.server ?? '未知'
          })
          return
        }
        const outcome = ledger.handle(signal)
        if (outcome.action === 'skipped') {
          const reason = outcome.reason ?? 'unknown'
          skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1
        } else {
          applied += 1
          options.onLedgerChanged()

          // 只提示「实时新建」的账本：更新尾巴支出、重算旧账、历史补账都不提示
          const notification = resolveAutoRecordedNotification(outcome, nowMs(), notifiedRaids)
          if (notification) {
            notifiedRaids.add(notification.raidId)
            options.onAutoRecorded?.(notification)
          }
        }
      } catch (error) {
        recordError(error instanceof Error ? error.message : String(error), 'chatlog-ingest', error)
      }
    },
    onError: (message) => {
      recordError(message, 'chatlog-watch', new Error(message))
    }
  })

  watcher.start(options.dataDir)

  const handle: ChatlogIngestHandle = {
    stop: () => {
      running = false
      watcher.stop()
      if (activeIngest === handle) activeIngest = null
    },
    pollOnce: (force = false) => watcher.pollOnce(force),
    diagnostics: () => {
      const stats = watcher.stats
      return {
        running,
        polls: stats.polls,
        filesRead: stats.files,
        rowsRead: stats.rows,
        signals: signalsSeen,
        watchWakes: stats.watchWakes,
        unstable: stats.unstable,
        applied,
        skippedByReason: { ...skippedByReason },
        lastSignalAt,
        lastError,
        lastErrorAt
      }
    }
  }

  activeIngest = handle
  return handle
}
