import type Database from 'better-sqlite3'
import type { LedgerRowData, RaidAggregates, RaidFilter, RaidPage, RaidSortField } from '@shared/types'

/**
 * 账本查询层（E02-S2）。
 *
 * 筛选、排序、分页全在 SQL 里：库里有 1000 条时，渲染层只该拿到一页；
 * 「总共多少条、合计多少钱」必须和这一页出自同一句 WHERE，否则两个数字早晚对不上。
 *
 * 排序字段只认白名单——用户输入永远不进 ORDER BY。
 */

type Db = Database.Database

const SORT_COLUMNS: Record<RaidSortField, string> = {
  startedAt: 'datetime(r.started_at)',
  character: 'c.name',
  dungeon: 'r.dungeon_name',
  income: 'r.income_total',
  expense: 'r.expense_total',
  net: 'r.net_total'
}

const DEFAULT_PAGE_SIZE = 50
const MAX_PAGE_SIZE = 200

interface Where {
  sql: string
  params: unknown[]
}

/** 拼 WHERE；所有值都走占位符，只有片段的形态由这里决定 */
function buildWhere(filter: RaidFilter): Where {
  const parts: string[] = []
  const params: unknown[] = []

  const keyword = filter.keyword?.trim()
  if (keyword) {
    parts.push('(c.name LIKE ? OR r.dungeon_name LIKE ? OR c.server LIKE ?)')
    const like = `%${keyword}%`
    params.push(like, like, like)
  }
  if (filter.character) {
    parts.push('c.name = ?')
    params.push(filter.character)
  }
  if (filter.dungeon) {
    parts.push('r.dungeon_name = ?')
    params.push(filter.dungeon)
  }
  if (filter.source === 'auto' || filter.source === 'manual') {
    parts.push('r.source = ?')
    params.push(filter.source)
  }
  if (filter.stats === 'included') parts.push("r.status != 'excluded'")
  if (filter.stats === 'excluded') parts.push("r.status = 'excluded'")

  // started_at 里混着 `+08:00` 与 `Z` 两种写法，必须先归一成 UTC 再比
  if (filter.from) {
    parts.push('datetime(r.started_at) >= datetime(?)')
    params.push(filter.from)
  }
  if (filter.to) {
    parts.push('datetime(r.started_at) <= datetime(?)')
    params.push(filter.to)
  }

  return { sql: parts.length > 0 ? `WHERE ${parts.join(' AND ')}` : '', params }
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.trunc(value)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

/** 把外部传进来的条件收干净：非法值一律退回默认，不报错 */
function normalize(filter: RaidFilter): Required<Pick<RaidFilter, 'page' | 'pageSize'>> & RaidFilter {
  return {
    ...filter,
    page: clampInt(filter.page, 1, 1, 100000),
    pageSize: clampInt(filter.pageSize, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE)
  }
}

function orderClause(filter: RaidFilter): string {
  const field = filter.sortBy && filter.sortBy in SORT_COLUMNS ? filter.sortBy : 'startedAt'
  const column = SORT_COLUMNS[field]
  const direction = filter.sortOrder === 'asc' ? 'ASC' : 'DESC'
  // 末尾永远跟 id，保证同值行的顺序稳定，翻页不会出现重复或漏行
  return `ORDER BY ${column} ${direction}, r.id DESC`
}

function emptyPage(page: number, pageSize: number): RaidPage {
  return {
    rows: [],
    total: 0,
    page,
    pageSize,
    aggregates: { count: 0, incomeTotal: 0, expenseTotal: 0, netTotal: 0 },
    facets: { characters: [], dungeons: [] }
  }
}

/** 查一页账本 + 同条件下的全量聚合 + 下拉候选 */
export function queryRaids(db: Db, input: RaidFilter = {}): RaidPage {
  const filter = normalize(input)
  const page = filter.page as number
  const pageSize = filter.pageSize as number
  const where = buildWhere(filter)

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS "count",
              COALESCE(SUM(r.income_total), 0) AS "incomeTotal",
              COALESCE(SUM(r.expense_total), 0) AS "expenseTotal",
              COALESCE(SUM(r.net_total), 0) AS "netTotal"
       FROM raids r
       JOIN characters c ON c.id = r.character_id
       ${where.sql}`
    )
    .get(...where.params) as RaidAggregates

  if (totalRow.count === 0) {
    return { ...emptyPage(page, pageSize), facets: readFacets(db) }
  }

  const offset = (page - 1) * pageSize
  const rows = db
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
              r.status AS status,
              r.source AS source,
              r.include_in_stats AS "includeInStats"
       FROM raids r
       JOIN characters c ON c.id = r.character_id
       ${where.sql}
       ${orderClause(filter)}
       LIMIT ? OFFSET ?`
    )
    .all(...where.params, pageSize, offset)
    .map((row) => {
      // SQLite 没有 boolean，0/1 在这里收口一次，渲染层不用再判数字
      const record = row as Omit<LedgerRowData, 'includeInStats'> & { includeInStats: number }
      return { ...record, includeInStats: record.includeInStats === 1 }
    })

  return {
    rows,
    total: totalRow.count,
    page,
    pageSize,
    aggregates: totalRow,
    facets: readFacets(db)
  }
}

/** 下拉候选：库里出现过的角色与副本，不受当前筛选影响 */
function readFacets(db: Db): RaidPage['facets'] {
  const characters = db
    .prepare(
      `SELECT DISTINCT c.name AS name FROM raids r JOIN characters c ON c.id = r.character_id ORDER BY c.name`
    )
    .all() as Array<{ name: string }>
  const dungeons = db
    .prepare('SELECT DISTINCT dungeon_name AS name FROM raids ORDER BY dungeon_name')
    .all() as Array<{ name: string }>

  return {
    characters: characters.map((row) => row.name),
    dungeons: dungeons.map((row) => row.name)
  }
}
