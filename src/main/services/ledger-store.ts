import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { LedgerRowData, LedgerSummary, ManualRaidInput, ManualRaidResult } from '@shared/types'
import { countsInStats, parseDungeonScale, SCALE_EXCLUDED_NOTE } from '@shared/dungeon-scale'
import { characterNameOf } from '@main/services/game-dir'
import type { ParsedArchive } from '@main/services/gkp-parse'
import { COUNTED_RAID_SQL, STAT_TOTALS_SQL, timeWhere } from '@main/services/query-scope'

/**
 * 账本写入层（E01-S7）。
 *
 * 只做一件事：把一份 `ParsedArchive` 安全地写进库，并保证重复写不产生重复账。
 * 三条判定按顺序：
 *   1. `raids.content_hash` 命中 → 同一份字节已经入过账（改名、移动、复制都算）
 *   2. `import_logs.signature` 命中过 success → 这份文件处理过
 *   3. 都没有 → 事务写入
 *
 * 收 `Database` 参数而不是自己去取连接：这一层是纯 node，测试里直接给临时库。
 */

type Db = Database.Database

/** 同角色同地图的「时间相近」窗口：±2 小时 */
const CONFLICT_WINDOW_MS = 2 * 60 * 60 * 1000

export interface ImportMeta {
  /** 源文件绝对路径（游戏目录里的那份） */
  sourcePath: string
  /** 角色目录标签，如 `198158383609986661@zhcn_hd/素霏` */
  characterLabel: string
  /** 原始字节 sha1，来自 ParsedArchive.bufferHash */
  contentHash: string
  /** 归档留档路径（userData/sources/<hash>.jx3dat） */
  rawCopyPath?: string
}

export type ImportOutcome =
  | { status: 'success'; raidId: number }
  | {
      status: 'duplicate'
      raidId: number | null
      reason: 'content-hash' | 'signature' | 'merged'
    }
  | { status: 'failed'; error: string }

/** 文件身份：路径 + 内容，用来判断「这份文件处理过没有」 */
export function signatureOf(meta: ImportMeta): string {
  return sha1(`${meta.sourcePath}|${meta.contentHash}`)
}

/** 每次尝试的键：加时间与随机段，保证 import_logs 能留全历史 */
function attemptKeyOf(signature: string): string {
  return sha1(`${signature}|${Date.now()}|${randomUUID()}`)
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex')
}

function nowIso(): string {
  return new Date().toISOString()
}

/**
 * 导入一份归档。永不抛：失败会写一条 `parse_error` 日志并返回 failed。
 */
export function importArchive(db: Db, archive: ParsedArchive, meta: ImportMeta): ImportOutcome {
  const signature = signatureOf(meta)

  const sameContent = db
    .prepare('SELECT id FROM raids WHERE content_hash = ?')
    .get(meta.contentHash) as { id: number } | undefined
  if (sameContent) {
    writeImportLog(db, meta, signature, 'duplicate', 'content_hash 已存在')
    return { status: 'duplicate', raidId: sameContent.id, reason: 'content-hash' }
  }

  // import_logs 没有 raid_id 列，这条只用来判断"这份文件成功过没有"；
  // 真正的重复由上面的 content_hash 兜住，命中这里说明 raids 行被手工删过。
  const priorSuccess = db
    .prepare("SELECT id FROM import_logs WHERE signature = ? AND status = 'success' LIMIT 1")
    .get(signature) as { id: number } | undefined
  if (priorSuccess) {
    writeImportLog(db, meta, signature, 'duplicate', 'signature 已导入过')
    return { status: 'duplicate', raidId: null, reason: 'signature' }
  }

  try {
    const run = db.transaction((): number => {
      const characterId = upsertCharacter(db, meta.characterLabel, archive)
      const raidId = insertRaid(db, characterId, archive, meta)
      insertLoot(db, raidId, archive)
      insertAccounts(db, raidId, archive)
      recomputeTotals(db, raidId)
      resolveConflict(db, raidId, characterId, archive)
      writeImportLog(db, meta, signature, 'success')
      return raidId
    })
    return { status: 'success', raidId: run() }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 失败日志必须写在事务外：否则会被一起回滚，等于「失败却没有任何痕迹」
    try {
      writeImportLog(db, meta, signature, 'parse_error', message)
    } catch (logError) {
      console.error('[ledger-store] 连失败日志都写不进去:', logError)
    }
    return { status: 'failed', error: message }
  }
}

/**
 * 同一场副本里「离开又进来」会再落一个归档文件，两段接续通常只差几分钟。
 * 这个窗口内、同角色、同副本同难度的并进已有那一场，不再单独记一笔。
 * 阈值取得小是有意的：连刷两场同名副本一般也要二三十分钟，30 分钟足够分开。
 */
const MERGE_WINDOW_MS = 30 * 60 * 1000

/** 去掉 `25人普通` / `10人英雄` 这类前缀，只留副本本名 */
function dungeonBase(name: string): string {
  const base = name.replace(/^\d{1,3}\s*人\s*(?:普通|英雄|挑战)?\s*/, '').trim()
  return base || name
}

/** 同副本同难度；难度缺一边（`洛阳之战` 对 `25人普通洛阳之战`）按同一场算 */
function sameDungeon(a: string, b: string): boolean {
  if (dungeonBase(a) !== dungeonBase(b)) return false
  const diffA = inferDifficulty(a)
  const diffB = inferDifficulty(b)
  return diffA === diffB || diffA === null || diffB === null
}

/** 找可以并入的上一段；找不到返回 null */
function findMergeCandidate(
  db: Db,
  characterId: number,
  dungeonName: string,
  startedAt: string | undefined
): number | null {
  if (!startedAt) return null
  const started = Date.parse(startedAt)
  if (!Number.isFinite(started)) return null

  const rows = db
    .prepare(
      `SELECT id, dungeon_name, started_at FROM raids
       WHERE character_id = ? AND totals_locked = 0
       ORDER BY started_at DESC LIMIT 30`
    )
    .all(characterId) as { id: number; dungeon_name: string; started_at: string }[]

  for (const row of rows) {
    const time = Date.parse(row.started_at)
    if (!Number.isFinite(time)) continue
    if (Math.abs(time - started) > MERGE_WINDOW_MS) continue
    if (sameDungeon(row.dungeon_name, dungeonName)) return row.id
  }
  return null
}

/** 只建了场次、还没有明细时的备注 */
export const META_ONLY_NOTE = '明细待补：归档是加密格式，收支将按聊天记录补齐'

export interface FileRaidSeed {
  dungeonName: string
  startedAt?: string
}

/**
 * 只凭归档文件名建一条空场次。
 *
 * 加密归档读不出内容，但「这个文件出现」本身就是这一场发生过的最可靠证据：
 * 文件名里有开始时间、副本名、难度，够用来切聊天记录的时间窗。
 * 这里刻意不写 loot / accounts —— 明细由聊天记录补齐（见 chat-import），
 * 两条链路按 `raids.content_hash` 对齐，谁先到都不会重复建账。
 */
export function ensureRaidFromFile(
  db: Db,
  meta: ImportMeta,
  seed: FileRaidSeed
): ImportOutcome {
  const signature = signatureOf(meta)

  const sameContent = db
    .prepare('SELECT id FROM raids WHERE content_hash = ?')
    .get(meta.contentHash) as { id: number } | undefined
  if (sameContent) {
    return { status: 'duplicate', raidId: sameContent.id, reason: 'content-hash' }
  }

  try {
    const run = db.transaction((): { raidId: number; merged: boolean } => {
      const name = characterNameOf(meta.characterLabel) || '未知角色'
      const characterId = upsertCharacterRow(
        db,
        name,
        serverFromLabel(meta.characterLabel),
        meta.characterLabel
      )
      const dungeonName = seed.dungeonName || '未知副本'

      const candidate = findMergeCandidate(db, characterId, dungeonName, seed.startedAt)
      if (candidate !== null) {
        writeImportLog(db, meta, signature, 'success', `并入已有场次 #${candidate}（同场分片）`)
        return { raidId: candidate, merged: true }
      }

      const raidId = insertRaidRow(db, {
        characterId,
        dungeonName,
        startedAt: seed.startedAt ?? nowIso(),
        difficulty: inferDifficulty(dungeonName),
        playerCount: 0,
        sourcePath: meta.sourcePath,
        contentHash: meta.contentHash,
        note: META_ONLY_NOTE
      })
      writeImportLog(db, meta, signature, 'success', '仅建立场次（归档加密，明细待补）')
      return { raidId, merged: false }
    })

    const result = run()
    if (result.merged) {
      return { status: 'duplicate', raidId: result.raidId, reason: 'merged' }
    }
    return { status: 'success', raidId: result.raidId }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    try {
      writeImportLog(db, meta, signature, 'parse_error', message)
    } catch (logError) {
      console.error('[ledger-store] 连失败日志都写不进去:', logError)
    }
    return { status: 'failed', error: message }
  }
}

/** 归档文件名里常见的难度后缀；识别不到就留空，让用户填 */
function inferDifficulty(dungeonName: string): string | null {
  if (dungeonName.includes('挑战')) return '挑战'
  if (dungeonName.includes('英雄')) return '英雄'
  if (dungeonName.includes('普通')) return '普通'
  return null
}

/**
 * 区服：角色目录里带 `#区服@客户端` 的形态才有得取，其余写「未知」。
 * 不猜——猜错会让同名角色串账。
 */
export function serverFromLabel(label: string): string {
  for (const segment of label.split('/')) {
    if (!segment.startsWith('#')) continue
    const at = segment.indexOf('@')
    const head = at >= 0 ? segment.slice(1, at) : segment.slice(1)
    if (head) return head
  }
  return '未知'
}

function characterName(archive: ParsedArchive, label: string): string {
  const fromAccounts = archive.accounts.find((item) => item.characterName)?.characterName
  if (fromAccounts) return fromAccounts
  return characterNameOf(label) || '未知角色'
}

function upsertCharacter(db: Db, label: string, archive: ParsedArchive): number {
  return upsertCharacterRow(db, characterName(archive, label), serverFromLabel(label), label)
}

export function upsertCharacterRow(db: Db, name: string, server: string, label: string): number {
  const existing = db
    .prepare('SELECT id FROM characters WHERE name = ? AND server = ?')
    .get(name, server) as { id: number } | undefined
  if (existing) {
    // 人工记账没有角色目录，空 label 不能把已经绑好的 role_dir 抹掉
    if (label) {
      db.prepare('UPDATE characters SET role_dir = ?, updated_at = ? WHERE id = ?').run(
        label,
        nowIso(),
        existing.id
      )
    }
    return existing.id
  }

  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, ?, NULL, 0, ?, ?, ?)`
    )
    .run(name, server, label || null, nowIso(), nowIso())
  return Number(info.lastInsertRowid)
}

function insertRaid(
  db: Db,
  characterId: number,
  archive: ParsedArchive,
  meta: ImportMeta
): number {
  return insertRaidRow(db, {
    characterId,
    dungeonName: archive.dungeonName || '未知副本',
    startedAt: archive.startedAt ?? nowIso(),
    difficulty: inferDifficulty(archive.dungeonName),
    playerCount: archive.participants.length,
    sourcePath: meta.sourcePath,
    contentHash: meta.contentHash,
    note: null
  })
}

interface RaidRowInput {
  characterId: number
  dungeonName: string
  startedAt: string
  difficulty: string | null
  playerCount: number
  sourcePath: string
  contentHash: string
  note: string | null
}

function insertRaidRow(db: Db, input: RaidRowInput): number {
  // 规格在入库时落一次：5 人本不该进统计，往后再改判定规则也不影响已记的账
  const includeInStats = countsInStats(parseDungeonScale(input.dungeonName)) ? 1 : 0
  const info = db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         player_count, player_count_confirmed, include_in_stats,
         status, source, source_file, content_hash,
         income_total, expense_total, net_total, note, created_at, updated_at
       ) VALUES (?, ?, ?, ?, NULL, ?, 0, ?, ?, 'auto', ?, ?, 0, 0, 0, ?, ?, ?)`
    )
    .run(
      input.characterId,
      input.dungeonName,
      input.difficulty,
      input.startedAt,
      input.playerCount,
      includeInStats,
      includeInStats === 1 ? 'draft' : 'excluded',
      input.sourcePath,
      input.contentHash,
      buildNote(input.note, includeInStats),
      nowIso(),
      nowIso()
    )
  return Number(info.lastInsertRowid)
}

/** 备注可能有两层含义（为什么没明细 / 为什么不计入统计），都要留下 */
function buildNote(extra: string | null | undefined, includeInStats: number): string | null {
  const parts = [extra, includeInStats === 1 ? null : SCALE_EXCLUDED_NOTE].filter(
    (part): part is string => Boolean(part)
  )
  return parts.length > 0 ? parts.join('；') : null
}

/**
 * 人工记一笔（E02-S5）。
 *
 * 不走「场次 + 明细」那套：补录只有总额，没有能对账的明细行，
 * 所以金额直接落在 `raids` 上并置 `totals_locked`，后续任何重算都不许覆盖它。
 */
export function createManualRaid(db: Db, input: ManualRaidInput): ManualRaidResult {
  const name = input.characterName.trim()
  if (!name) return { ok: false, reason: '角色名不能为空' }

  const dungeon = input.dungeonName.trim()
  if (!dungeon) return { ok: false, reason: '副本名不能为空' }

  const income = Number(input.income)
  const expense = Number(input.expense)
  if (!Number.isFinite(income) || !Number.isFinite(expense)) {
    return { ok: false, reason: '金额必须是不小于 0 的数字' }
  }
  if (income < 0 || expense < 0) return { ok: false, reason: '金额不能为负' }
  if (income === 0 && expense === 0) return { ok: false, reason: '收入和支出至少填一项' }

  const startedMs = Date.parse(input.startedAt)
  if (Number.isNaN(startedMs)) return { ok: false, reason: '日期不合法' }
  const startedAt = new Date(startedMs).toISOString()

  const characterId = upsertCharacterRow(db, name, input.server.trim() || '未知', '')
  const school = input.school.trim()
  if (school) {
    // 只写值、不置 school_confirmed：那一位留给 E02-S6 的心法推断与确认
    db.prepare('UPDATE characters SET school = ?, updated_at = ? WHERE id = ?').run(
      school,
      nowIso(),
      characterId
    )
  }

  // 5 人本照收，但按既有口径标成不计入统计
  const includeInStats = countsInStats(parseDungeonScale(dungeon)) ? 1 : 0
  const now = nowIso()
  const info = db
    .prepare(
      `INSERT INTO raids (
         character_id, dungeon_name, difficulty, started_at, ended_at,
         player_count, player_count_confirmed, include_in_stats,
         status, source, source_file, content_hash,
         income_total, expense_total, net_total, note, totals_locked, created_at, updated_at
       ) VALUES (?, ?, ?, ?, NULL, NULL, 0, ?, ?, 'manual', NULL, NULL, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      characterId,
      dungeon,
      inferDifficulty(dungeon),
      startedAt,
      includeInStats,
      includeInStats === 1 ? 'confirmed' : 'excluded',
      income,
      expense,
      income - expense,
      buildNote(input.note, includeInStats),
      now,
      now
    )

  return { ok: true, raidId: Number(info.lastInsertRowid) }
}

function insertLoot(db: Db, raidId: number, archive: ParsedArchive): void {
  if (archive.loot.length === 0) return
  const statement = db.prepare(
    `INSERT INTO raid_loot (raid_id, record_key, item_name, quality, source_npc, buyer, price, category, n_ui_id, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const item of archive.loot) {
    statement.run(
      raidId,
      item.recordKey ?? null,
      item.itemName ?? null,
      item.quality ?? null,
      item.sourceNpc ?? null,
      item.buyer ?? null,
      item.price,
      item.category,
      item.nUiId ?? null,
      item.occurredAt ?? null
    )
  }
}

function insertAccounts(db: Db, raidId: number, archive: ParsedArchive): void {
  if (archive.accounts.length === 0) return
  const statement = db.prepare(
    `INSERT INTO raid_accounts (raid_id, record_key, character_name, counterparty, direction, amount, kind, map_id, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const item of archive.accounts) {
    statement.run(
      raidId,
      item.recordKey ?? null,
      item.characterName || '未知角色',
      item.counterparty ?? null,
      item.direction,
      item.amount,
      item.kind,
      item.mapId ?? null,
      item.occurredAt ?? null
    )
  }
}

/** 汇总口径：只算非 System 的收支，System 单列，不并入总收入/总支出 */
export function recomputeTotals(db: Db, raidId: number): void {
  // 人工定过的金额优先：这里一旦重写，用户刚改的数字会在下一次导入/拆分里悄悄消失
  const locked = db.prepare('SELECT totals_locked AS locked FROM raids WHERE id = ?').get(raidId) as
    | { locked: number }
    | undefined
  if (locked?.locked === 1) return

  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN direction = 'income' THEN amount END), 0) AS income,
         COALESCE(SUM(CASE WHEN direction = 'expense' THEN amount END), 0) AS expense
       FROM raid_accounts
       WHERE raid_id = ? AND kind != 'system'`
    )
    .get(raidId) as { income: number; expense: number }

  db.prepare(
    'UPDATE raids SET income_total = ?, expense_total = ?, net_total = ?, updated_at = ? WHERE id = ?'
  ).run(row.income, row.expense, row.income - row.expense, nowIso(), raidId)
}

/**
 * 冲突裁决：同角色、同地图、开始时间 ±2 小时、内容不同 → 留明细多的一方。
 * 不合并明细：合并要逐条判断「这是不是同一笔」，猜错就是把两场的账搅在一起，且不可逆。
 */
function resolveConflict(db: Db, raidId: number, characterId: number, archive: ParsedArchive): void {
  if (!archive.startedAt) return
  const startedMs = Date.parse(archive.startedAt)
  if (Number.isNaN(startedMs)) return

  const others = db
    .prepare(
      `SELECT r.id AS id, r.started_at AS startedAt, r.content_hash AS contentHash,
         (SELECT COUNT(*) FROM raid_loot WHERE raid_id = r.id)
         + (SELECT COUNT(*) FROM raid_accounts WHERE raid_id = r.id) AS detailRows
       FROM raids r
       WHERE r.character_id = ? AND r.dungeon_name = ? AND r.id != ?`
    )
    .all(characterId, archive.dungeonName || '未知副本', raidId) as Array<{
    id: number
    startedAt: string
    contentHash: string | null
    detailRows: number
  }>

  const newRows = archive.loot.length + archive.accounts.length
  for (const other of others) {
    if (other.contentHash === archive.bufferHash) continue
    const otherMs = Date.parse(other.startedAt)
    if (Number.isNaN(otherMs) || Math.abs(otherMs - startedMs) > CONFLICT_WINDOW_MS) continue

    if (newRows < other.detailRows) {
      db.prepare('UPDATE raids SET status = ?, note = ? WHERE id = ?').run(
        'excluded',
        `疑似与场次 #${other.id} 重复（同角色同地图 ±2 小时，明细更少）`,
        raidId
      )
      return
    }

    db.prepare('UPDATE raids SET status = ?, note = ? WHERE id = ?').run(
      'excluded',
      `疑似与场次 #${raidId} 重复（同角色同地图 ±2 小时，明细更少）`,
      other.id
    )
    db.prepare('UPDATE raids SET note = ? WHERE id = ?').run(`已取代场次 #${other.id}`, raidId)
  }
}

type ImportLogStatus = 'success' | 'parse_error' | 'skipped' | 'duplicate'

function writeImportLog(
  db: Db,
  meta: ImportMeta,
  signature: string,
  status: ImportLogStatus,
  errorMessage?: string
): void {
  db.prepare(
    `INSERT INTO import_logs (file_path, content_hash, import_key, signature, parsed_at, status, error_message, raw_copy_path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    meta.sourcePath,
    meta.contentHash,
    attemptKeyOf(signature),
    signature,
    nowIso(),
    status,
    errorMessage ?? null,
    meta.rawCopyPath ?? null
  )
}

/** 这份内容入过账没有——启动补偿用它跳过解析 */
export function hasContentHash(db: Db, contentHash: string): boolean {  const row = db.prepare('SELECT 1 AS hit FROM raids WHERE content_hash = ?').get(contentHash)
  return row !== undefined
}

/** 账本列表：默认最近 500 条，足够铺满界面；分页留给 E02 */
export function listRaids(db: Db, limit = 500): LedgerRowData[] {
  return db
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
              r.source AS source
       FROM raids r
       JOIN characters c ON c.id = r.character_id
       ORDER BY r.started_at DESC, r.id DESC
       LIMIT ?`
    )
    .all(limit) as LedgerRowData[]
}

/**
 * 汇总与统计同一口径（E03-S3）：5 人本、已排除的场次都不算。
 * 过去这里只写 `status != 'excluded'`，于是托盘的「今天赚了多少」和统计页
 * 对同一个问题给出两个答案，而且都不报错。
 */
export function getLedgerSummary(db: Db): LedgerSummary {
  // 聚合列也从 query-scope 取：同一个问题，SUM 只该有一种写法
  return db
    .prepare(
      `SELECT ${STAT_TOTALS_SQL}
       FROM raids r
       WHERE ${COUNTED_RAID_SQL}`
    )
    .get() as LedgerSummary
}

/** 库里有多少场次（含 excluded），空库判断用 */
export function countRaids(db: Db): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM raids').get() as { count: number }
  return row.count
}

export interface TodaySummary {
  raidCount: number
  /** 今日净收益：收入 - 支出，System 收支本来就没进这两项 */
  netTotal: number
}

/**
 * 今日汇总，托盘菜单用。
 *
 * 口径与统计页一致（E03-S3）：5 人本和已排除的场次都不进「今天赚了多少」，
 * 否则托盘和统计页会给出两个数字。
 *
 * `started_at` 在库里同时存在两种格式：解析出来的 `2026-12-07T20:43:37+08:00`
 * 和兜底的 `...Z`。直接比字符串会把时区不同的行排错位，所以走 `timeWhere` 里的
 * `datetime()` 归一。日期边界由调用方按本地时区算好传进来。
 */
export function getTodaySummary(db: Db, dayStartIso: string): TodaySummary {
  const time = timeWhere({ from: dayStartIso })
  const row = db
    .prepare(
      `SELECT ${STAT_TOTALS_SQL}
       FROM raids r
       WHERE ${COUNTED_RAID_SQL} AND ${time.sql}`
    )
    .get(...time.params) as TodaySummary & { incomeTotal: number; expenseTotal: number }
  return { raidCount: row.raidCount, netTotal: row.netTotal }
}

/**
 * 解析失败也要留痕：否则「没记上」和「没扫到」在日志里分不开。
 * 这条自身失败只打 console——不能因为记不上日志再崩一次。
 */
export function recordImportFailure(db: Db, meta: ImportMeta, message: string): void {
  try {
    writeImportLog(db, meta, signatureOf(meta), 'parse_error', message)
  } catch (error) {
    console.error('[ledger-store] 写失败日志失败:', error)
  }
}
