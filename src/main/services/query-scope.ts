import type { RaidFilter } from '@shared/types'

/**
 * 账本口径的唯一出处（E03-S3 / INV-5）。
 *
 * 「一场算不算钱」过去散在 listRaidsForExport、queryRaids、queryStatistics、
 * queryCharacters、托盘今日汇总、账本总汇总六处，前四句和后两句还不一样——
 * 5 人本因此进了托盘的「今天赚了多少」。数字差几场是不报错的，只能靠这里收成一处。
 *
 * 调用方仍然自己拼 `SELECT ... FROM raids r JOIN characters c ${where.sql}`，
 * 但口径、时间区间、聚合列只能从本文件取。
 */

/**
 * 唯一口径：只算「计入统计且没被排除」的场次。
 * 5 人本、标成 excluded 的都不进统计。
 */
export const COUNTED_RAID_SQL = "r.include_in_stats = 1 AND r.status != 'excluded'"

export interface Where {
  sql: string
  params: unknown[]
}

/**
 * 时间区间条件：账本筛选与统计页共用这一份。
 *
 * `started_at` 里混着 `+08:00` 与 `Z` 两种写法，必须先归一成 UTC 再比；
 * 也绝不能改成截字符串比较——跨零点的场次会被算到别的月里。
 * 带函数的比较用不上普通索引，004 迁移里有一条 datetime(started_at) 的表达式索引兜着。
 */
export function timeWhere(filter: Pick<RaidFilter, 'from' | 'to'>): Where {
  const parts: string[] = []
  const params: unknown[] = []

  if (filter.from) {
    parts.push('datetime(r.started_at) >= datetime(?)')
    params.push(filter.from)
  }
  if (filter.to) {
    parts.push('datetime(r.started_at) <= datetime(?)')
    params.push(filter.to)
  }

  return { sql: parts.join(' AND '), params }
}

/** 拼 WHERE；所有值都走占位符，只有片段的形态由这里决定 */
export function buildWhere(filter: RaidFilter): Where {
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
  if (filter.stats === 'included') parts.push(COUNTED_RAID_SQL)
  if (filter.stats === 'excluded') parts.push("r.status = 'excluded'")

  // 时间区间与统计页共用同一段表达式，两边数字才可能对得上
  const time = timeWhere(filter)
  if (time.sql) {
    parts.push(time.sql)
    params.push(...time.params)
  }

  return { sql: parts.length > 0 ? `WHERE ${parts.join(' AND ')}` : '', params }
}

/**
 * 聚合列。别名有两套只是为了让调用方少写映射：
 * - `LEDGER_TOTALS_SQL`：账本列表 / 导出（`count / incomeTotal / ...`）
 * - `STAT_TOTALS_SQL`：统计页（`raidCount / incomeTotal / ...`）
 *
 * 两套列名不同，算的是同一批 SUM——真正会分叉的是 WHERE，所以这里只在列上分两套。
 */
export const LEDGER_TOTALS_SQL = `
  COUNT(*) AS "count",
  COALESCE(SUM(r.income_total), 0) AS "incomeTotal",
  COALESCE(SUM(r.expense_total), 0) AS "expenseTotal",
  COALESCE(SUM(r.net_total), 0) AS "netTotal"`

export const STAT_TOTALS_SQL = `
  COUNT(*) AS raidCount,
  COALESCE(SUM(r.income_total), 0) AS incomeTotal,
  COALESCE(SUM(r.expense_total), 0) AS expenseTotal,
  COALESCE(SUM(r.net_total), 0) AS netTotal`
