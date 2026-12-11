import type Database from 'better-sqlite3'
import type {
  CharacterRow,
  LedgerRowData,
  RaidAggregates,
  RaidExpenses,
  RaidFilter,
  RaidPage,
  RaidSortField,
  StatBucket,
  StatisticsData
} from '@shared/types'
import { parseDungeonScale } from '@shared/dungeon-scale'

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
  endedAt: 'datetime(r.ended_at)',
  character: 'c.name',
  dungeon: 'r.dungeon_name',
  income: 'r.income_total',
  expense: 'r.expense_total',
  net: 'r.net_total'
}

/**
 * 一行的明细构成：底薪 / 补贴 / 竞拍。
 * 用三个按 kind 的关联子查询而不是再发一次「取这一页所有明细」，
 * 因为 50 行的 extra query 在 IPC 上比 SQL 里三次索引查询贵得多。
 */
const KIND_BREAKDOWN_SQL = `
  COALESCE((SELECT SUM(a.amount) FROM raid_accounts a WHERE a.raid_id = r.id AND a.kind = 'salary'), 0) AS salary,
  COALESCE((SELECT SUM(a.amount) FROM raid_accounts a WHERE a.raid_id = r.id AND a.kind = 'subsidy'), 0) AS subsidy,
  COALESCE((SELECT SUM(a.amount) FROM raid_accounts a WHERE a.raid_id = r.id AND a.kind = 'trade'), 0) AS trade`

const DEFAULT_PAGE_SIZE = 50
const MAX_PAGE_SIZE = 200

/**
 * 唯一口径：只算「计入统计且没被排除」的场次。
 * 5 人本、标成 excluded 的都不进统计；账本的「计入统计」筛选与统计页共用这一句，
 * 否则两边的合计早晚有一天会差几场，而且都不报错。
 */
const COUNTED_RAID_SQL = "r.include_in_stats = 1 AND r.status != 'excluded'"

interface Where {
  sql: string
  params: unknown[]
}

/**
 * 时间区间条件：账本筛选与统计页共用这一份。
 *
 * `started_at` 里混着 `+08:00` 与 `Z` 两种写法，必须先归一成 UTC 再比；
 * 也绝不能改成截字符串比较——跨零点的场次会被算到别的月里。
 */
function timeWhere(filter: Pick<RaidFilter, 'from' | 'to'>): Where {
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
              COALESCE(r.ended_at, '') AS "endedAt",
              COALESCE(r.note, '') AS note,
              ${KIND_BREAKDOWN_SQL},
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
      const record = row as Omit<LedgerRowData, 'includeInStats' | 'scale'> & {
        includeInStats: number
      }
      return {
        ...record,
        includeInStats: record.includeInStats === 1,
        // 规格不进 SQL：判定规则要能单独测试，也免得每次改表都写迁移
        scale: parseDungeonScale(record.dungeon)
      }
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

/**
 * 导出用的取数：同一个筛选、同一个排序，但不分页（E05-S1）。
 *
 * 分页只该影响屏幕——导出永远是「这个筛选下的全部」。
 * WHERE 与 ORDER BY 都来自上面那两个函数，所以「导出合计 = 列表合计」
 * 不是靠两边各自算完再对，而是因为它们问的是同一句话。
 */
export function listRaidsForExport(
  db: Db,
  input: Omit<RaidFilter, 'page' | 'pageSize'> = {}
): { rows: LedgerRowData[]; aggregates: RaidAggregates } {
  const filter = input as RaidFilter
  const where = buildWhere(filter)

  const aggregates = db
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
              COALESCE(r.ended_at, '') AS "endedAt",
              COALESCE(r.note, '') AS note,
              ${KIND_BREAKDOWN_SQL},
              r.status AS status,
              r.source AS source,
              r.include_in_stats AS "includeInStats"
       FROM raids r
       JOIN characters c ON c.id = r.character_id
       ${where.sql}
       ${orderClause(filter)}`
    )
    .all(...where.params)
    .map((row) => {
      const record = row as Omit<LedgerRowData, 'includeInStats' | 'scale'> & {
        includeInStats: number
      }
      return {
        ...record,
        includeInStats: record.includeInStats === 1,
        scale: parseDungeonScale(record.dungeon)
      }
    })

  return { rows, aggregates }
}

/** 下拉候选：库里出现过的角色与副本，不受当前筛选影响 */function readFacets(db: Db): RaidPage['facets'] {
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

/**
 * 一场里「我花了多少钱、买到了什么」（E02-S3）。
 *
 * 金额来自 `raids.expense_total`（收支账算出来的，是权威值）；
 * 物品名来自 `raid_loot` 里买家是本角色的行。
 * 两边对不上时补一条差额行——明细的职责是解释这一行，不是推翻它。
 */
export function listRaidExpenses(db: Db, raidId: number): RaidExpenses {
  const raid = db
    .prepare(
      `SELECT COALESCE(r.expense_total, 0) AS total, c.name AS character
       FROM raids r
       JOIN characters c ON c.id = r.character_id
       WHERE r.id = ?`
    )
    .get(raidId) as { total: number; character: string } | undefined

  if (!raid) return { items: [], total: 0 }
  if (raid.total <= 0) return { items: [], total: raid.total }

  const purchases = db
    .prepare(
      `SELECT COALESCE(NULLIF(TRIM(item_name), ''), '未命名物品') AS label, price AS amount
       FROM raid_loot
       WHERE raid_id = ? AND buyer = ? AND category = 'loot' AND price > 0
       ORDER BY price DESC, id`
    )
    .all(raidId, raid.character) as Array<{ label: string; amount: number }>

  const items: RaidExpenses['items'] = purchases.map((row) => ({
    label: row.label,
    amount: row.amount
  }))

  const bought = items.reduce((acc, item) => acc + item.amount, 0)
  const rest = raid.total - bought

  // 差额兜底：手动改过金额、或买了账外的东西（非掉落类支出），否则两处永远对不上
  if (Math.abs(rest) > 0.004) {
    items.push({ label: rest > 0 ? '其他支出' : '与总额的差额', amount: rest })
  }

  return { items, total: raid.total }
}

// ---------------------------------------------------------------- 角色页 / 统计页

/** 角色档案 + 各自在账本里的成绩；一场都没有的角色也要出现 */
export function queryCharacters(db: Db): CharacterRow[] {
  const rows = db
    .prepare(
      `SELECT c.id AS id,
              c.name AS name,
              c.server AS server,
              COALESCE(c.school, '') AS school,
              c.school_confirmed AS schoolConfirmed,
              COALESCE(c.role_dir, '') AS roleDir,
              COUNT(r.id) AS raidCount,
              COALESCE(SUM(r.income_total), 0) AS incomeTotal,
              COALESCE(SUM(r.expense_total), 0) AS expenseTotal,
              COALESCE(SUM(r.net_total), 0) AS netTotal,
              MAX(r.started_at) AS lastRaidAt
       FROM characters c
       LEFT JOIN raids r ON r.character_id = c.id AND ${COUNTED_RAID_SQL}
       GROUP BY c.id
       ORDER BY netTotal DESC, c.name ASC`
    )
    .all() as Array<Omit<CharacterRow, 'lastDungeon' | 'schoolConfirmed'> & { schoolConfirmed: number }>

  // 最近一场打的什么本：窗口函数取每个角色最新的一行
  const latest = db
    .prepare(
      `WITH ranked AS (
         SELECT character_id,
                dungeon_name,
                ROW_NUMBER() OVER (PARTITION BY character_id ORDER BY started_at DESC, id DESC) AS rn
         FROM raids r
         WHERE ${COUNTED_RAID_SQL}
       )
       SELECT character_id AS characterId, dungeon_name AS dungeonName FROM ranked WHERE rn = 1`
    )
    .all() as Array<{ characterId: number; dungeonName: string }>

  const dungeonOf = new Map<number, string>()
  for (const item of latest) dungeonOf.set(item.characterId, item.dungeonName)

  return rows.map((row) => ({
    ...row,
    schoolConfirmed: row.schoolConfirmed === 1,
    lastDungeon: dungeonOf.get(row.id) ?? ''
  }))
}

/** 统计页：总览 + 按副本 / 按角色 / 按月；区间与账本共用 `timeWhere` */
export function queryStatistics(db: Db, filter: Pick<RaidFilter, 'from' | 'to'> = {}): StatisticsData {
  // 口径 + 区间：四条 SQL 全部挂同一段条件，少挂一条就会出现「合计对不上排行」
  const time = timeWhere(filter)
  const scope = `WHERE ${COUNTED_RAID_SQL}${time.sql ? ` AND ${time.sql}` : ''}`

  const overview = db
    .prepare(
      `SELECT COUNT(*) AS raidCount,
              COALESCE(SUM(r.income_total), 0) AS incomeTotal,
              COALESCE(SUM(r.expense_total), 0) AS expenseTotal,
              COALESCE(SUM(r.net_total), 0) AS netTotal,
              MIN(r.started_at) AS firstAt,
              MAX(r.started_at) AS lastAt
       FROM raids r
       ${scope}`
    )
    .get(...time.params) as Omit<StatisticsData['overview'], 'avgNet'> & { firstAt: string | null }

  const sumSql = `COUNT(*) AS raidCount,
                  COALESCE(SUM(r.income_total), 0) AS incomeTotal,
                  COALESCE(SUM(r.expense_total), 0) AS expenseTotal,
                  COALESCE(SUM(r.net_total), 0) AS netTotal`

  const byDungeon = db
    .prepare(
      `SELECT r.dungeon_name AS label, ${sumSql}
       FROM raids r ${scope}
       GROUP BY r.dungeon_name
       ORDER BY netTotal DESC, raidCount DESC`
    )
    .all(...time.params) as StatBucket[]

  const byCharacter = db
    .prepare(
      `SELECT c.name AS label, ${sumSql}
       FROM raids r JOIN characters c ON c.id = r.character_id
       ${scope}
       GROUP BY c.name
       ORDER BY netTotal DESC, raidCount DESC`
    )
    .all(...time.params) as StatBucket[]

  // 月份直接截字符串前 7 位：started_at 里带本地偏移，转 UTC 会把月末几小时挪到上个月
  const byMonth = db
    .prepare(
      `SELECT substr(r.started_at, 1, 7) AS label, ${sumSql}
       FROM raids r ${scope}
       GROUP BY label
       ORDER BY label ASC`
    )
    .all(...time.params) as StatBucket[]

  // 折线要按角色切换，所以多取一维：月 × 角色。同一段 scope、同一段 substr，口径不会分叉
  const byMonthByCharacter = db
    .prepare(
      `SELECT substr(r.started_at, 1, 7) AS label, c.name AS character, ${sumSql}
       FROM raids r JOIN characters c ON c.id = r.character_id
       ${scope}
       GROUP BY label, c.name
       ORDER BY label ASC, netTotal DESC`
    )
    .all(...time.params) as Array<StatBucket & { character: string }>

  return {
    overview: {
      ...overview,
      avgNet: overview.raidCount > 0 ? overview.netTotal / overview.raidCount : 0
    },
    byDungeon,
    byCharacter,
    byMonth,
    byMonthByCharacter
  }
}
