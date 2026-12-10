import type Database from 'better-sqlite3'
import { isKnownXinfa, schoolOfXinfaName } from '@shared/xinfa'
import type { CharacterSchoolResult, PendingCharacter } from '@shared/types'

type Db = Database.Database

/**
 * 角色心法（E02-S6）。
 *
 * 原则：**心法的唯一权威是 `characters.school`**。账本列表、统计页、角色页
 * 全部 `JOIN characters` 取这一列（见 `ledger-query.ts`），所以在这里改一次，
 * 该角色名下的历史场次自动跟着变——不需要回填，也没有第二份副本会和它对不上。
 *
 * `school_confirmed` 表达的是"人确认过"，不是"有值"：
 *   - 0：值可能是导入时顺手带的，也可能是空，界面上标「心法未确认」
 *   - 1：人选的，任何推断路径都不得覆盖
 */

/** 还没确认过心法的角色。空 school 的和"有值但没确认"的都算——后者同样不可信 */
export function listUnconfirmedCharacters(db: Db): PendingCharacter[] {
  return db
    .prepare(
      `SELECT id, name, COALESCE(server, '') AS server
         FROM characters
        WHERE school_confirmed = 0
        ORDER BY name ASC`
    )
    .all() as PendingCharacter[]
}

/**
 * 写入心法并置为已确认。
 *
 * 校验放在这一层而不是 IPC：测试要能直接调到这里，IPC 只做类型收窄。
 * 表外心法一律拒绝——放进去之后图标、门派色、按门派筛选全部失效，
 * 而这种坏数据没有任何界面能修回来。
 */
export function setCharacterSchool(
  db: Db,
  input: { characterId: number; school: string }
): CharacterSchoolResult {
  const school = input.school.trim()
  if (!isKnownXinfa(school)) return { ok: false, reason: 'unknown-school' }

  const exists = db.prepare('SELECT id FROM characters WHERE id = ?').get(input.characterId)
  if (!exists) return { ok: false, reason: 'not-found' }

  db.prepare(
    `UPDATE characters
        SET school = ?, school_confirmed = 1, updated_at = ?
      WHERE id = ?`
  ).run(school, new Date().toISOString(), input.characterId)

  return { ok: true }
}

/** 推断来源：谁给的这个心法 */
export type SchoolSource = 'combat' | 'chat'

export interface SchoolInference {
  school: string | null
  source: SchoolSource | null
}

/**
 * 三级推断的第一、二级（战斗统计文件 → 聊天关键词）。
 *
 * **两个 provider 现在恒返回 null，这是故意的。**
 *   - 战斗统计文件：格式尚未验证（真机 `.jx3dat` 连容器都判不出来）
 *   - 聊天关键词：`chatlog_*.v2.db` 还没有样本，字段与加密状态都不明
 *
 * 在这里写一个"按角色名猜门派"的兜底会更好看，但猜错会直接写进
 * `school_confirmed = 1` 的权威列，污染头像、门派色和筛选，且用户无法察觉。
 * 所以宁可返回 null，让角色页问人一次。
 *
 * 数据源通了以后只改这两个 provider，调用点不动。
 */
function inferFromCombat(): string | null {
  return null
}

function inferFromChat(): string | null {
  return null
}

/** 推断一个角色的心法；命中即视为可确认。两路都没结果就返回 null，交给界面问人 */
export function inferSchoolFor(db: Db, characterId: number): SchoolInference {
  const row = db.prepare('SELECT id FROM characters WHERE id = ?').get(characterId)
  if (!row) return { school: null, source: null }

  const fromCombat = inferFromCombat()
  if (fromCombat && isKnownXinfa(fromCombat)) return { school: fromCombat, source: 'combat' }

  const fromChat = inferFromChat()
  if (fromChat && isKnownXinfa(fromChat)) return { school: fromChat, source: 'chat' }

  return { school: null, source: null }
}

/** 心法对应的门派，给界面顺手显示用（表外返回空串） */
export function schoolOfSchool(name: string): string {
  return schoolOfXinfaName(name)
}
