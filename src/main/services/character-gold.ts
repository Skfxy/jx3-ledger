import type Database from 'better-sqlite3'
import type { CharacterGoldResult } from '@shared/types'

type Db = Database.Database

/** 单角色金币上限：拦的是手滑多打几位，不是业务规则 */
export const MAX_CHARACTER_GOLD = 1_000_000_000

/**
 * 手动写入某个角色的背包金币（单位：金，0 ~ 10 亿的整数）。
 * 手动值置 `gold_manual = 1`，之后游戏快照自动同步不会再覆盖它。
 */
export function setCharacterGold(
  db: Db,
  input: { characterId: number; gold: number }
): CharacterGoldResult {
  if (
    !Number.isInteger(input.gold) ||
    input.gold < 0 ||
    input.gold > MAX_CHARACTER_GOLD
  ) {
    return { ok: false, reason: 'invalid-gold' }
  }
  const exists = db.prepare('SELECT id FROM characters WHERE id = ?').get(input.characterId)
  if (!exists) return { ok: false, reason: 'not-found' }

  const now = new Date().toISOString()
  db.prepare(
    `UPDATE characters
        SET gold = ?, gold_manual = 1, gold_snapshot_at = NULL,
            gold_updated_at = ?, updated_at = ?
      WHERE id = ?`
  ).run(input.gold, now, now, input.characterId)
  return { ok: true }
}

/** 恢复自动同步：解除手动锁，下一次轮询/登录会用游戏快照更新金币 */
export function setCharacterGoldAuto(db: Db, characterId: number): CharacterGoldResult {
  const exists = db.prepare('SELECT id FROM characters WHERE id = ?').get(characterId)
  if (!exists) return { ok: false, reason: 'not-found' }
  const now = new Date().toISOString()
  db.prepare(
    `UPDATE characters
        SET gold_manual = 0, gold_snapshot_at = NULL, updated_at = ?
      WHERE id = ?`
  ).run(now, characterId)
  return { ok: true }
}

/** 切换某个角色是否计入背包金币合计 */
export function setCharacterGoldIncluded(
  db: Db,
  input: { characterId: number; included: boolean }
): CharacterGoldResult {
  const exists = db.prepare('SELECT id FROM characters WHERE id = ?').get(input.characterId)
  if (!exists) return { ok: false, reason: 'not-found' }

  db.prepare(
    `UPDATE characters
        SET gold_included = ?, updated_at = ?
      WHERE id = ?`
  ).run(input.included ? 1 : 0, new Date().toISOString(), input.characterId)
  return { ok: true }
}