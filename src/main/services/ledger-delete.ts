import type Database from 'better-sqlite3'
import type { DeleteResult } from '@shared/types'

/**
 * 删除账目与删除角色。
 *
 * 删除是不可撤销的硬删除：账目行连同收支、掉落、聊天来源明细一起清掉，
 * 同时清理指向它的改账记录，避免「最近操作」里留下点不动的撤销项。
 *
 * 自动记账（source = 'auto'）删除前会写一条 deleted_raids 墓碑，
 * 防止程序重启回看最近 3 天聊天记录时把删掉的账目/角色重新建回来。
 */

type Db = Database.Database

interface RaidDeleteRow {
  id: number
  character_id: number
  source: string
  content_hash: string | null
  ended_at: string | null
  role_dir: string | null
}

interface CharacterDeleteRow {
  id: number
  name: string
  server: string
  role_dir: string | null
}

/** 与 chatlog-ledger 的结算复用时间窗保持一致（±10 分钟） */
export const DELETED_RAID_WINDOW_SECONDS = 600

function nowIso(): string {
  return new Date().toISOString()
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/** 从 `chat:<角色 key>:<收口秒>` 里解析角色 key；解析失败用角色目录兜底 */
function characterKeyOf(contentHash: string | null, roleDir: string | null): string | null {
  if (contentHash && contentHash.startsWith('chat:')) {
    const splitAt = contentHash.lastIndexOf(':')
    if (splitAt > 'chat:'.length) {
      const key = contentHash.slice('chat:'.length, splitAt).trim()
      if (key) return key
    }
  }
  const trimmed = roleDir?.trim()
  return trimmed ? trimmed : null
}

function insertTombstone(
  db: Db,
  row: { contentHash: string | null; characterKey: string | null; endedAt: string | null }
): void {
  db.prepare(
    'INSERT INTO deleted_raids (content_hash, character_key, ended_at, deleted_at) VALUES (?, ?, ?, ?)'
  ).run(row.contentHash, row.characterKey, row.endedAt, nowIso())
}

/** 删除一场的所有明细、改账记录和主行（事务内调用） */
function deleteRaidRows(db: Db, raidId: number): void {
  db.prepare('DELETE FROM raid_loot WHERE raid_id = ?').run(raidId)
  db.prepare('DELETE FROM raid_accounts WHERE raid_id = ?').run(raidId)
  db.prepare('DELETE FROM raid_chat_sources WHERE raid_id = ?').run(raidId)
  db.prepare("DELETE FROM edit_logs WHERE target_table = 'raids' AND target_id = ?").run(raidId)
  db.prepare('DELETE FROM raids WHERE id = ?').run(raidId)
}

/**
 * 聊天记账判断某条结算是否已被用户删除。
 *
 * 同时匹配 content_hash 与「同角色 ±10 分钟」：同一场可能被旧/新两个聊天库
 * 各读一遍导致收口秒差几秒，只按 hash 匹配挡不住第二份来源。
 */
export function isRaidTombstoned(
  db: Db,
  contentHash: string,
  characterKey: string,
  fromIso: string,
  toIso: string
): boolean {
  try {
    const exact = db
      .prepare('SELECT 1 AS hit FROM deleted_raids WHERE content_hash = ? LIMIT 1')
      .get(contentHash)
    if (exact) return true
    const nearby = db
      .prepare(
        `SELECT 1 AS hit FROM deleted_raids
          WHERE character_key = ? AND ended_at IS NOT NULL
            AND ended_at BETWEEN ? AND ?
          LIMIT 1`
      )
      .get(characterKey, fromIso, toIso)
    return nearby !== undefined
  } catch {
    // 老库迁移尚未跑到 007 时不让补账整体失败：没有墓碑表就当没有删除记录
    return false
  }
}

/** 硬删除一场账目；自动账目同时写墓碑，防止聊天补账复活 */
export function deleteRaid(db: Db, raidId: number): DeleteResult {
  if (!Number.isInteger(raidId) || raidId <= 0) {
    return { ok: false, reason: '参数不合法' }
  }
  try {
    const result = db.transaction((): DeleteResult => {
      const raid = db
        .prepare(
          `SELECT r.id, r.character_id, r.source, r.content_hash, r.ended_at,
                  c.role_dir
             FROM raids r
             LEFT JOIN characters c ON c.id = r.character_id
            WHERE r.id = ?`
        )
        .get(raidId) as RaidDeleteRow | undefined
      if (!raid) return { ok: false, reason: '账目不存在，可能已被删除' }

      if (raid.source === 'auto') {
        insertTombstone(db, {
          contentHash: raid.content_hash,
          characterKey: characterKeyOf(raid.content_hash, raid.role_dir),
          endedAt: raid.ended_at
        })
      }
      deleteRaidRows(db, raidId)
      return { ok: true }
    })()
    return result
  } catch (error) {
    return { ok: false, reason: failureMessage(error, '删除账目失败') }
  }
}

/** 删除角色；有账目时一并删除该角色名下全部账目并写墓碑 */
export function deleteCharacter(db: Db, characterId: number): DeleteResult {
  if (!Number.isInteger(characterId) || characterId <= 0) {
    return { ok: false, reason: '参数不合法' }
  }
  try {
    const result = db.transaction((): DeleteResult => {
      const character = db
        .prepare('SELECT id, name, server, role_dir FROM characters WHERE id = ?')
        .get(characterId) as CharacterDeleteRow | undefined
      if (!character) return { ok: false, reason: '角色不存在，可能已被删除' }

      const raids = db
        .prepare(
          `SELECT id, character_id, source, content_hash, ended_at, NULL AS role_dir
             FROM raids WHERE character_id = ?`
        )
        .all(characterId) as RaidDeleteRow[]

      for (const raid of raids) {
        if (raid.source === 'auto') {
          insertTombstone(db, {
            contentHash: raid.content_hash,
            characterKey: characterKeyOf(raid.content_hash, character.role_dir),
            endedAt: raid.ended_at
          })
        }
        deleteRaidRows(db, raid.id)
      }

      db.prepare('DELETE FROM characters WHERE id = ?').run(characterId)
      return { ok: true, deletedRaids: raids.length }
    })()
    return result
  } catch (error) {
    return { ok: false, reason: failureMessage(error, '删除角色失败') }
  }
}