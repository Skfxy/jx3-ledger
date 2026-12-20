import { statSync } from 'node:fs'
import type Database from 'better-sqlite3'
import { isKnownXinfa } from '@shared/xinfa'
import { plainName, presenceDbPath, readPresence } from '@main/services/character-presence'
import {
  inferXinfaFromForce,
  readXinfaFromCombatLog
} from '@main/services/character-school-infer'
import { logError } from '@main/services/logger'

type Db = Database.Database

/** 轮询间隔：`dungeon_stat.v3.db` 在角色在线时几乎实时刷新（登录/切心法都会动 mtime） */
export const SCHOOL_SYNC_POLL_MS = 5000

export interface SchoolSyncOptions {
  dataDir: string
  getDb: () => Db | null
  onChanged?: () => void
  pollMs?: number
}

export interface SchoolSyncHandle {
  stop: () => void
  /** 立即同步一次（新角色入库后调用），返回本次写入的心法条数 */
  syncNow: () => number
}

/** 给一条在场记录推心法：先 force（单心法门派直接定），再战斗日志（双心法门派看心法 ID）。都没有返回 null */
export function inferXinfaForPresence(dataDir: string, row: { guid: string; force: number }): string | null {
  const fromForce = inferXinfaFromForce(row.force)
  if (fromForce) return fromForce
  return readXinfaFromCombatLog(dataDir, row.guid)
}

/**
 * 把 `dungeon_stat.v3.db` 里能确定的心法预填到 `characters.school`。
 *
 * 三条硬规矩（见计划 Always）：
 * - 只写 `school`，绝不碰 `school_confirmed`（保持 0，等人在角色页确认）；
 * - SQL 里再守一道 `school_confirmed = 0 AND (school IS NULL OR school = '')`，已确认/已有值的一律不改；
 * - 写入值必须过 `isKnownXinfa` 白名单，推不出来就空着。
 *
 * 对角色先用 `role_dir`（`<guid>@zhcn_hd`），没有再用 `name + server`。
 */
export function syncSchoolsFromPresence(db: Db, dataDir: string): number {
  const dbFile = presenceDbPath(dataDir)
  if (!dbFile) return 0
  const rows = readPresence(dbFile)
  if (rows.length === 0) return 0

  const byRoleDir = db.prepare('SELECT id FROM characters WHERE role_dir LIKE ? AND school_confirmed = 0')
  const byNameServer = db.prepare(
    'SELECT id FROM characters WHERE name = ? AND server = ? AND school_confirmed = 0'
  )
  const byId = db.prepare('SELECT school, school_confirmed FROM characters WHERE id = ?')
  // 只允许改未确认、且当前为空或仍是自动推断出的合法心法；导入/手填的未知值一律不动
  const update = db.prepare(
    `UPDATE characters SET school = ?, updated_at = ?
      WHERE id = ? AND school_confirmed = 0
        AND (school IS NULL OR school = '' OR school = ?)`
  )
  const now = new Date().toISOString()
  let changed = 0

  for (const row of rows) {
    if (!row.guid) continue
    const xinfa = inferXinfaForPresence(dataDir, row)
    if (!xinfa || !isKnownXinfa(xinfa)) continue

    const hits = [
      ...byRoleDir.all(`${row.guid}@%`),
      ...byNameServer.all(plainName(row), row.server || '未知')
    ] as Array<{ id: number }>
    const seen = new Set<number>()
    for (const hit of hits) {
      if (seen.has(hit.id)) continue
      seen.add(hit.id)
      const current = byId.get(hit.id) as { school: string | null; school_confirmed: number } | undefined
      if (!current || current.school_confirmed !== 0) continue
      // 已有值且不在心法白名单里（历史导入/手写）不覆盖；已确认的同理不改
      if (current.school && !isKnownXinfa(current.school)) continue
      if (current.school === xinfa) continue
      const info = update.run(xinfa, now, hit.id, current.school)
      if (info.changes > 0) changed += 1
    }
  }
  return changed
}

export interface CurrentRoleCharacterInput {
  guid: string
  name: string
  server: string
  school?: string | null
}

export interface CurrentRoleCharacterSyncResult {
  id: number
  created: boolean
  schoolChanged: boolean
  school: string | null
}

/**
 * 当前登录角色同步：把监听到的角色追加进 characters，并顺手适配心法。
 *
 * - 新角色自动建档（school_confirmed 保持 0，仍需人确认一次）；
 * - 已有角色只在未确认、且原值为空/自动推断值时更新心法——切心法后自动适配，已确认的不动；
 * - 返回结果供调用方决定是否通知界面刷新。
 */
export function syncCurrentRoleCharacter(
  db: Db,
  dataDir: string,
  role: CurrentRoleCharacterInput
): CurrentRoleCharacterSyncResult | null {
  const name = role.name.trim()
  if (!name) return null
  const server = role.server.trim() || '未知'
  const roleDir = /^\d+$/.test(role.guid) ? `${role.guid}@zhcn_hd` : null
  const now = new Date().toISOString()

  const existing = db
    .prepare('SELECT id, school, school_confirmed, role_dir FROM characters WHERE name = ? AND server = ?')
    .get(name, server) as
    | { id: number; school: string | null; school_confirmed: number; role_dir: string | null }
    | undefined

  let id: number
  let created = false
  if (existing) {
    id = existing.id
    if (roleDir && existing.role_dir !== roleDir) {
      db.prepare('UPDATE characters SET role_dir = ?, updated_at = ? WHERE id = ?').run(roleDir, now, id)
    }
  } else {
    const info = db
      .prepare(
        `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
         VALUES (?, ?, NULL, 0, ?, ?, ?)`
      )
      .run(name, server, roleDir, now, now)
    id = Number(info.lastInsertRowid)
    created = true
  }

  let xinfa = role.school && isKnownXinfa(role.school) ? role.school : null
  if (!xinfa && role.guid) {
    const dbFile = presenceDbPath(dataDir)
    const rows = dbFile ? readPresence(dbFile) : []
    const row = rows.find((item) => item.guid === role.guid)
    xinfa = row
      ? inferXinfaForPresence(dataDir, row)
      : readXinfaFromCombatLog(dataDir, role.guid)
    if (xinfa && !isKnownXinfa(xinfa)) xinfa = null
  }

  const current = db
    .prepare('SELECT school, school_confirmed FROM characters WHERE id = ?')
    .get(id) as { school: string | null; school_confirmed: number } | undefined
  if (!current) return null

  let schoolChanged = false
  if (
    xinfa &&
    current.school_confirmed === 0 &&
    (!current.school || isKnownXinfa(current.school)) &&
    current.school !== xinfa
  ) {
    const info = db
      .prepare(
        `UPDATE characters SET school = ?, updated_at = ?
          WHERE id = ? AND school_confirmed = 0
            AND (school IS NULL OR school = '' OR school = ?)`
      )
      .run(xinfa, now, id, current.school)
    schoolChanged = info.changes > 0
  }

  return {
    id,
    created,
    schoolChanged,
    school: xinfa ?? current.school ?? null
  }
}

function mtimeOf(file: string | null): number {
  if (!file) return -1
  try {
    return statSync(file).mtimeMs
  } catch {
    return -1
  }
}

/** 启动同步 + 轮询 `dungeon_stat.v3.db` 的 mtime：变化即视为登录/切心法事件，重新同步 */
export function startSchoolSync(options: SchoolSyncOptions): SchoolSyncHandle {
  const pollMs = options.pollMs ?? SCHOOL_SYNC_POLL_MS
  let lastMtime = Number.NaN

  const run = (): number => {
    const db = options.getDb()
    if (!db) return 0
    try {
      const changed = syncSchoolsFromPresence(db, options.dataDir)
      if (changed > 0) options.onChanged?.()
      return changed
    } catch (error) {
      logError('school-sync', error)
      return 0
    }
  }

  const tick = (): void => {
    const mtime = mtimeOf(presenceDbPath(options.dataDir))
    if (mtime !== lastMtime) {
      lastMtime = mtime
      if (mtime >= 0) run()
    }
  }

  tick()
  const timer = setInterval(tick, pollMs)
  timer.unref?.()

  return {
    stop: () => clearInterval(timer),
    syncNow: run
  }
}