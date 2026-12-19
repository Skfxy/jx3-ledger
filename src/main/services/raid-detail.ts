import type Database from 'better-sqlite3'
import type {
  AccountDirection,
  RaidDetailAccountRow,
  RaidDetailData,
  RaidDetailSource,
  RaidSource,
  RaidStatus
} from '@shared/types'

type Db = Database.Database

/**
 * 场次详情页的数据：标题区 + 三指标 + 收支明细 + 聊天来源时间线。
 * raid_chat_sources 是 005 新增的；老账没有来源行时 sources 为空数组，界面按「无来源原文」处理，
 * 不从别处猜原文来补。
 */
export function queryRaidDetail(db: Db, raidId: number): RaidDetailData | null {
  const raid = db
    .prepare(
      `SELECT r.id AS id,
              c.name AS character,
              c.server AS server,
              COALESCE(c.school, '') AS xinfa,
              r.dungeon_name AS dungeon,
              COALESCE(r.difficulty, '') AS difficulty,
              COALESCE(r.player_count, 0) AS "playerCount",
              r.income_total AS income,
              r.expense_total AS expense,
              r.net_total AS net,
              r.started_at AS "startedAt",
              COALESCE(r.ended_at, '') AS "endedAt",
              COALESCE(r.note, '') AS note,
              r.status AS status,
              r.source AS source,
              r.include_in_stats AS "includeInStats"
       FROM raids r
       JOIN characters c ON c.id = r.character_id
       WHERE r.id = ?`
    )
    .get(raidId) as
    | (Omit<RaidDetailData, 'includeInStats' | 'accounts' | 'sources' | 'status' | 'source'> & {
        includeInStats: number
        status: RaidStatus
        source: RaidSource
      })
    | undefined

  if (!raid) return null

  const accounts = db
    .prepare(
      `SELECT id,
              direction,
              kind,
              amount,
              occurred_at AS occurredAt
       FROM raid_accounts
       WHERE raid_id = ?
       ORDER BY occurred_at IS NULL, occurred_at ASC, id ASC`
    )
    .all(raidId) as Array<
    Omit<RaidDetailAccountRow, 'direction'> & { direction: AccountDirection }
  >

  const sources = db
    .prepare(
      `SELECT id,
              kind,
              occurred_at AS occurredAt,
              text
       FROM raid_chat_sources
       WHERE raid_id = ?
       ORDER BY occurred_at IS NULL, occurred_at ASC, id ASC`
    )
    .all(raidId) as RaidDetailSource[]

  return {
    ...raid,
    includeInStats: raid.includeInStats === 1,
    accounts,
    sources
  }
}