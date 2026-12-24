import { listGameProcessPids, queryProcessStartedAtMs } from '@main/services/game-process'
import { pickCurrentRoleEvidence, scanRoleEvidence } from '@main/services/current-role'
import type { RoleEvidence } from '@main/services/current-role'
import { pickCurrent, presenceDbPath, readPresence, DEFAULT_IDLE_MS, plainName } from '@main/services/character-presence'
import type { PresenceRow } from '@main/services/character-presence'
import { inferSchoolHintForPresence, inferXinfaForPresence } from '@main/services/character-school-sync'
import { schoolOfXinfaName } from '@shared/xinfa'
import { logError } from '@main/services/logger'
import type { CurrentRoleInfo } from '@shared/types'

/**
 * 当前登录角色运行时：定时轮询游戏进程 + 角色证据，变化时回调。
 *
 * 轮询间隔 3 秒：切换角色后最多 3 秒界面就能更新，且只有 tasklist 一次轻量调用；
 * 进程启动时间只在 PID 变化时才查一次 PowerShell。
 */

export interface CurrentRoleWatcherOptions {
  dataDir: string
  intervalMs?: number
  onChange?: (role: CurrentRoleInfo | null) => void
}

const DEFAULT_INTERVAL_MS = 3000
const PRESENCE_CACHE_MS = 10000

let timer: NodeJS.Timeout | null = null
let busy = false
let currentRole: CurrentRoleInfo | null = null
let cachedPid: number | null = null
let cachedStartedAtMs: number | null = null
let presenceCache: { at: number; rows: PresenceRow[] } | null = null
let lastErrorAt = 0

const ERROR_LOG_INTERVAL_MS = 60 * 1000

export function getCurrentRoleInfo(): CurrentRoleInfo | null {
  return currentRole
}

function sameRole(a: CurrentRoleInfo | null, b: CurrentRoleInfo | null): boolean {
  if (a === null || b === null) return a === b
  return (
    a.guid === b.guid &&
    a.name === b.name &&
    a.server === b.server &&
    a.school === b.school &&
    a.schoolHint === b.schoolHint &&
    a.inDungeon === b.inDungeon &&
    a.dungeonIds.join(',') === b.dungeonIds.join(',')
  )
}

function updateCurrentRole(next: CurrentRoleInfo | null, options: CurrentRoleWatcherOptions): void {
  if (sameRole(currentRole, next) && (next === null || currentRole !== null)) {
    // 角色没变但时间在走：刷新 observedAt，不触发界面变化回调
    if (next) currentRole = next
    return
  }
  currentRole = next
  console.info(
    next
      ? `[current-role] 当前角色：${next.name}·${next.server}（${next.school ?? '未知心法'}，${next.source}）`
      : '[current-role] 当前无在线角色'
  )
  options.onChange?.(next)
}

function loadPresenceRows(dataDir: string, force = false): PresenceRow[] {
  const now = Date.now()
  if (!force && presenceCache && now - presenceCache.at < PRESENCE_CACHE_MS) return presenceCache.rows
  const dbFile = presenceDbPath(dataDir)
  if (!dbFile) {
    presenceCache = { at: now, rows: [] }
    return []
  }
  try {
    const rows = readPresence(dbFile)
    presenceCache = { at: now, rows }
    return rows
  } catch {
    presenceCache = { at: now, rows: presenceCache?.rows ?? [] }
    return presenceCache.rows
  }
}

function enrichFromPresence(
  base: {
    guid: string
    name: string
    server: string
    source: CurrentRoleInfo['source']
  },
  rows: PresenceRow[],
  dataDir: string
): CurrentRoleInfo {
  const row = rows.find((item) => item.guid === base.guid)
  const dungeonIds = row?.dungeonIds ?? []
  let school: string | null = null
  let schoolHint: string | null = null
  try {
    // 先 force（单心法门派直接定），双心法门派回退到该角色最新战斗日志
    school = inferXinfaForPresence(dataDir, { guid: base.guid, force: row?.force ?? -1 })
    schoolHint = row ? inferSchoolHintForPresence(row) : null
    if (!schoolHint && school) schoolHint = schoolOfXinfaName(school) || null
  } catch {
    school = null
  }
  return {
    guid: base.guid,
    name: row && base.source === 'presence' ? plainName(row) || base.name : base.name,
    server: base.server || row?.server || '未知',
    school,
    schoolHint,
    inDungeon: dungeonIds.length > 0,
    dungeonIds,
    source: base.source,
    observedAt: new Date().toISOString()
  }
}

function evidenceToRole(evidence: RoleEvidence, rows: PresenceRow[], dataDir: string): CurrentRoleInfo {
  return enrichFromPresence(
    {
      guid: evidence.guid,
      name: evidence.name,
      server: evidence.server,
      source: 'game-session'
    },
    rows,
    dataDir
  )
}

async function poll(options: CurrentRoleWatcherOptions): Promise<void> {
  if (busy) return
  busy = true
  try {
    const pids = await listGameProcessPids()
    if (pids.length === 0) {
      cachedPid = null
      cachedStartedAtMs = null
      updateCurrentRole(null, options)
      return
    }

    const pid = pids[0]
    if (cachedPid !== pid) {
      cachedPid = pid
      cachedStartedAtMs = await queryProcessStartedAtMs(pid)
      if (cachedStartedAtMs === null) {
        console.warn(`[current-role] 无法读取进程 ${pid} 启动时间，降级为全量日志判定`)
      }
    }

    // 进程启动时间拿不到时退回 0：靠日志里的 OnUserSettingsRelease 区分已切走的角色
    const gameStartedAtMs = cachedStartedAtMs ?? 0
    const evidences = scanRoleEvidence(options.dataDir, gameStartedAtMs)
    const picked = pickCurrentRoleEvidence(evidences)
    if (picked) {
      const rows = loadPresenceRows(options.dataDir)
      updateCurrentRole(evidenceToRole(picked, rows, options.dataDir), options)
      return
    }

    // 兜底：没有 SG#data / MY 日志的客户端，用 dungeon_stat 在场库
    const rows = loadPresenceRows(options.dataDir)
    const row = pickCurrent(rows, Date.now(), DEFAULT_IDLE_MS)
    if (row) {
      updateCurrentRole(
        enrichFromPresence(
          { guid: row.guid, name: plainName(row), server: row.server, source: 'presence' },
          rows,
          options.dataDir
        ),
        options
      )
      return
    }

    updateCurrentRole(null, options)
  } catch (error) {
    const now = Date.now()
    if (now - lastErrorAt > ERROR_LOG_INTERVAL_MS) {
      lastErrorAt = now
      logError('current-role', error instanceof Error ? error : new Error(String(error)))
    }
  } finally {
    busy = false
  }
}

export function startCurrentRoleWatcher(options: CurrentRoleWatcherOptions): void {
  stopCurrentRoleWatcher()
  currentRole = null
  cachedPid = null
  cachedStartedAtMs = null
  presenceCache = null
  busy = false
  const interval = options.intervalMs ?? DEFAULT_INTERVAL_MS
  void poll(options)
  timer = setInterval(() => void poll(options), interval)
  timer.unref?.()
}

export function stopCurrentRoleWatcher(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

/** 仅在测试中重置模块状态 */
export function resetCurrentRoleForTest(): void {
  stopCurrentRoleWatcher()
  currentRole = null
  cachedPid = null
  cachedStartedAtMs = null
  presenceCache = null
  busy = false
}