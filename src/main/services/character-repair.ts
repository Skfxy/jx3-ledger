import type Database from 'better-sqlite3'
import { join } from 'node:path'
import { readRoleInfo } from '@main/services/current-role'

type Db = Database.Database

/**
 * 角色名解析与占位角色修复。
 *
 * 聊天库目录名是 `<guid>@zhcn_hd`。早期解析不到真名时会直接拿 guid 当 `characters.name`，
 * 结果同一 guid 同时出现「数字角色」和「真名角色」。这里用角色目录里的 `info.jx3dat`
 * 和 `role_dir` 精确匹配，把占位角色安全并入真名角色。
 */

export interface CharacterRecord {
  id: number
  name: string
  server: string
  roleDir: string
}

export interface ResolvedRoleInfo {
  name: string
  server: string
}

const ROLE_DIR_KEY = /^(\d{1,128})@zhcn_(hd|wg)$/

/** 空名或纯数字 guid 名都视为占位名 */
export function isPlaceholderCharacterName(name: string): boolean {
  const trimmed = (name ?? '').trim()
  return trimmed.length === 0 || /^\d+$/.test(trimmed)
}

/** `guid@zhcn_hd` → guid；格式不合法返回 null */
export function guidOfRoleDir(roleDir: string | null | undefined): string | null {
  const matched = ROLE_DIR_KEY.exec((roleDir ?? '').trim())
  return matched ? matched[1] : null
}

/** 该角色目录是否像正常的 `<guid>@zhcn_xx` */
export function isSafeRoleDirKey(characterKey: string): boolean {
  return ROLE_DIR_KEY.test(characterKey)
}

/** 从 `<dataDir>/<guid>@zhcn_hd/info.jx3dat` 读真名与区服；失败返回 null */
export function resolveRoleInfoFromDir(dataDir: string, characterKey: string): ResolvedRoleInfo | null {
  const matched = ROLE_DIR_KEY.exec(characterKey)
  if (!matched) return null
  try {
    const info = readRoleInfo(join(dataDir, characterKey))
    if (!info || info.uid !== matched[1]) return null
    const name = info.name.trim()
    if (isPlaceholderCharacterName(name)) return null
    return { name, server: info.server.trim() || '未知' }
  } catch {
    return null
  }
}

/** 找到同一 guid 下已有的角色（优先 role_dir 精确匹配，其次同 guid@ 前缀） */
export function listCharactersForGuid(db: Db, guid: string, roleDir?: string): CharacterRecord[] {
  const rows = db
    .prepare(
      `SELECT id, name, server, COALESCE(role_dir, '') AS roleDir
         FROM characters
        WHERE role_dir = ? OR role_dir LIKE ?`
    )
    .all(roleDir ?? '', `${guid}@%`) as CharacterRecord[]
  return rows
}

/** 聊天入库前找已有角色：role_dir 精确优先，其次真名+区服，最后再按 guid */
export function findCharacterForChatlog(
  db: Db,
  resolved: { name: string; server: string; characterKey?: string }
): CharacterRecord | null {
  const { name, server, characterKey } = resolved
  if (characterKey) {
    const guid = guidOfRoleDir(characterKey)
    if (guid) {
      const linked = listCharactersForGuid(db, guid, characterKey)
      const exactName = isPlaceholderCharacterName(name)
        ? undefined
        : linked.find(
            (item) =>
              item.name === name &&
              item.server === server &&
              !isPlaceholderCharacterName(item.name)
          )
      if (exactName) return exactName
      const real = linked.find((item) => !isPlaceholderCharacterName(item.name))
      if (real) return real
      if (linked.length > 0) return linked[0]
    }
  }
  if (isPlaceholderCharacterName(name)) return null
  const byName = db
    .prepare(
      `SELECT id, name, server, COALESCE(role_dir, '') AS roleDir
         FROM characters WHERE name = ? AND server = ?`
    )
    .get(name, server) as CharacterRecord | undefined
  return byName ?? null
}

/** 把占位角色合并到真名角色：迁移 raids、修正明细角色名、补齐 role_dir、删除空壳 */
export function mergePlaceholderInto(
  db: Db,
  placeholder: CharacterRecord,
  target: CharacterRecord
): boolean {
  try {
    const now = new Date().toISOString()
    const merge = db.transaction(() => {
      const raidIds = (
        db.prepare('SELECT id FROM raids WHERE character_id = ?').all(placeholder.id) as Array<{
          id: number
        }>
      ).map((row) => row.id)
      for (const raidId of raidIds) {
        db.prepare(
          "UPDATE raid_accounts SET character_name = ? WHERE raid_id = ? AND character_name = ?"
        ).run(target.name, raidId, placeholder.name)
      }
      db.prepare('UPDATE raids SET character_id = ?, updated_at = ? WHERE character_id = ?').run(
        target.id,
        now,
        placeholder.id
      )
      if (placeholder.roleDir && !target.roleDir) {
        db.prepare('UPDATE characters SET role_dir = ?, updated_at = ? WHERE id = ?').run(
          placeholder.roleDir,
          now,
          target.id
        )
      }
      db.prepare('DELETE FROM characters WHERE id = ?').run(placeholder.id)
    })
    merge()
    return true
  } catch {
    return false
  }
}

/**
 * 把数字占位角色并入同一 guid 的真名角色；找不到真名但有 `info.jx3dat` 时直接改名。
 * 全程按 role_dir / guid 精确匹配，不按金币或时间猜。返回修复的角色数。
 */
export function repairPlaceholderCharacters(db: Db, dataDir?: string): number {
  const characters = db
    .prepare(
      `SELECT id, name, server, COALESCE(role_dir, '') AS roleDir
         FROM characters`
    )
    .all() as CharacterRecord[]
  if (characters.length === 0) return 0

  const placeholders = characters.filter((item) => isPlaceholderCharacterName(item.name))
  if (placeholders.length === 0) return 0

  const infoByRoleDir = new Map<string, ResolvedRoleInfo | null>()
  const readInfo = (roleDir: string): ResolvedRoleInfo | null => {
    if (!dataDir || !roleDir) return null
    if (infoByRoleDir.has(roleDir)) return infoByRoleDir.get(roleDir) ?? null
    const resolved = resolveRoleInfoFromDir(dataDir, roleDir)
    infoByRoleDir.set(roleDir, resolved)
    return resolved
  }

  let repaired = 0
  const now = new Date().toISOString()

  for (const placeholder of placeholders) {
    const live = db
      .prepare('SELECT id, name, server, COALESCE(role_dir, \'\') AS roleDir FROM characters WHERE id = ?')
      .get(placeholder.id) as CharacterRecord | undefined
    if (!live || !isPlaceholderCharacterName(live.name)) continue

    const guid =
      (/^\d+$/.test(live.name) ? live.name : null) ?? guidOfRoleDir(live.roleDir)
    if (!guid) continue

    const info = live.roleDir ? readInfo(live.roleDir) : null
    const current = db
      .prepare(
        `SELECT id, name, server, COALESCE(role_dir, '') AS roleDir
           FROM characters
          WHERE id <> ?`
      )
      .all(live.id) as CharacterRecord[]
    const realOnes = current.filter((item) => !isPlaceholderCharacterName(item.name))
    const linked = realOnes.filter(
      (item) =>
        (live.roleDir && item.roleDir === live.roleDir) ||
        item.roleDir.startsWith(`${guid}@`)
    )
    const target =
      (info
        ? linked.find((item) => item.name === info.name && item.server === info.server) ??
          realOnes.find((item) => item.name === info.name && item.server === info.server)
        : undefined) ?? linked[0]

    if (!target && info) {
      // 没有真名角色：直接把这个占位角色改回真名和区服
      try {
        db.prepare(
          `UPDATE characters SET name = ?, server = ?, role_dir = ?, updated_at = ? WHERE id = ?`
        ).run(
          info.name,
          info.server,
          live.roleDir || `${guid}@zhcn_hd`,
          now,
          live.id
        )
        repaired += 1
      } catch {
        // 极少数情况下同名角色恰好被占用：跳过，下次启动再合并
      }
      continue
    }

    if (!target) continue

    if (mergePlaceholderInto(db, live, target)) repaired += 1
  }

  return repaired
}