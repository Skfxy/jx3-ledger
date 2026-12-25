import { statSync } from 'node:fs'
import type Database from 'better-sqlite3'
import { isKnownXinfa, schoolOfForce, schoolOfXinfaName } from '@shared/xinfa'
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

/** 给一条在场记录推门派名（force 只到门派，不猜心法）；不认识返回 null */
export function inferSchoolHintForPresence(row: { force: number }): string | null {
  return schoolOfForce(row.force)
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
  const byId = db.prepare('SELECT school, school_confirmed, school_hint FROM characters WHERE id = ?')
  // 只允许改未确认、且当前为空或仍是自动推断出的合法心法；手工改过的未知值一律不动
  const update = db.prepare(
    `UPDATE characters SET school = ?, updated_at = ?
      WHERE id = ? AND school_confirmed = 0
        AND (school IS NULL OR school = '' OR school = ?)`
  )
  // 门派提示只用于预填图标，不参与心法统计；随在场 force 更新
  const updateHint = db.prepare(
    `UPDATE characters SET school_hint = ?, updated_at = ?
      WHERE id = ? AND school_confirmed = 0
        AND (school_hint IS NULL OR school_hint <> ?)`
  )
  const now = new Date().toISOString()
  let changed = 0

  for (const row of rows) {
    if (!row.guid) continue
    const xinfaRaw = inferXinfaForPresence(dataDir, row)
    const xinfa = xinfaRaw && isKnownXinfa(xinfaRaw) ? xinfaRaw : null
    const schoolHint = inferSchoolHintForPresence(row)
    if (!xinfa && !schoolHint) continue

    const hits = [
      ...byRoleDir.all(`${row.guid}@%`),
      ...byNameServer.all(plainName(row), row.server || '未知')
    ] as Array<{ id: number }>
    const seen = new Set<number>()
    for (const hit of hits) {
      if (seen.has(hit.id)) continue
      seen.add(hit.id)
      const current = byId.get(hit.id) as
        | { school: string | null; school_confirmed: number; school_hint: string | null }
        | undefined
      if (!current || current.school_confirmed !== 0) continue
      let roleChanged = false
      if (schoolHint && current.school_hint !== schoolHint) {
        const hintInfo = updateHint.run(schoolHint, now, hit.id, schoolHint)
        if (hintInfo.changes > 0) roleChanged = true
      }
      if (xinfa && (!current.school || isKnownXinfa(current.school)) && current.school !== xinfa) {
        const info = update.run(xinfa, now, hit.id, current.school)
        if (info.changes > 0) roleChanged = true
      }
      if (roleChanged) changed += 1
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
  schoolHintChanged: boolean
  school: string | null
  schoolHint: string | null
}

interface SyncCharacterRow {
  id: number
  school: string | null
  school_confirmed: number
  role_dir: string | null
}

/**
 * 当前登录角色同步：把监听到的角色追加进 characters，并顺手适配心法。
 *
 * - 新角色自动建档（school_confirmed 保持 0，等用户手动改过才算确认）；
 * - 已有角色只在未确认、且原值为空/自动推断值时更新心法——切心法后自动适配，已确认的不动；
 * - 双心法只识别到门派时，额外写入 school_hint 供界面预填门派图标；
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

  // 优先按 role_dir 找已有角色，避免同一 guid 因名字变化再建一条
  const byRoleDir = roleDir
    ? (db
        .prepare(
          'SELECT id, school, school_confirmed, role_dir FROM characters WHERE role_dir = ? LIMIT 1'
        )
        .get(roleDir) as SyncCharacterRow | undefined)
    : undefined
  const existing =
    byRoleDir ??
    (db
      .prepare('SELECT id, school, school_confirmed, role_dir FROM characters WHERE name = ? AND server = ?')
      .get(name, server) as SyncCharacterRow | undefined)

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

  const dbFile = presenceDbPath(dataDir)
  const rows = dbFile ? readPresence(dbFile) : []
  const row = role.guid ? rows.find((item) => item.guid === role.guid) : undefined

  let xinfa = role.school && isKnownXinfa(role.school) ? role.school : null
  if (!xinfa && role.guid) {
    xinfa = row
      ? inferXinfaForPresence(dataDir, row)
      : readXinfaFromCombatLog(dataDir, role.guid)
    if (xinfa && !isKnownXinfa(xinfa)) xinfa = null
  }
  // 双心法只到门派时也记下门派名，供界面预填门派图标；不影响 school 权威列
  const schoolHint =
    (row ? inferSchoolHintForPresence(row) : null) ?? (xinfa ? schoolOfXinfaName(xinfa) : null)

  const current = db
    .prepare('SELECT school, school_confirmed, school_hint FROM characters WHERE id = ?')
    .get(id) as
    | { school: string | null; school_confirmed: number; school_hint: string | null }
    | undefined
  if (!current) return null

  let schoolHintChanged = false
  if (schoolHint && current.school_hint !== schoolHint) {
    const info = db
      .prepare(
        `UPDATE characters SET school_hint = ?, updated_at = ?
          WHERE id = ? AND school_confirmed = 0
            AND (school_hint IS NULL OR school_hint <> ?)`
      )
      .run(schoolHint, now, id, schoolHint)
    schoolHintChanged = info.changes > 0
  }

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
    schoolHintChanged,
    school: xinfa ?? current.school ?? null,
    schoolHint: schoolHint ?? current.school_hint ?? null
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