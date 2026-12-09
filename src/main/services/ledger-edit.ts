import type Database from 'better-sqlite3'
import type { AccountDirection, EditLogEntry, EditResult, RaidDetailRow } from '@shared/types'
import { recomputeTotals } from '@main/services/ledger-store'

/**
 * 改账层（E02-S1）：合并、拆分、撤销。
 *
 * 三个动作都是「用户明确点了才发生」，各自一个事务 + 一条 edit_logs。
 * 撤销不靠反操作，而是按 before_json 里存的行快照覆盖回去——反操作容易漏字段。
 *
 * 全部函数返回判别式结果，不抛：界面要能直接把 reason 显示出来。
 */

type Db = Database.Database

/** 可合并的时间窗：同角色、同地图、开始时间相差不超过 2 小时（OQ-9 保持 2h） */
export const MERGE_WINDOW_MS = 2 * 60 * 60 * 1000

/** 行内改账只能改这两个数：净额是算出来的，不单独给入口 */
export type AdjustField = 'income' | 'expense'

/** 单场金额上限：拦的是手滑多打几位，不是业务规则 */
const MAX_ADJUST_AMOUNT = 1_000_000_000

interface RaidRow {
  id: number
  character_id: number
  dungeon_name: string
  difficulty: string | null
  started_at: string
  player_count: number | null
  include_in_stats: number
  status: string
  source: string
  content_hash: string | null
  note: string | null
}

interface RawDetailRow {
  id: number
  raid_id: number
  [key: string]: unknown
}

/** 合并快照：两侧场次的原状态 + 被搬走的明细整行 */
interface MergeSnapshot {
  op: 'merge'
  keepId: number
  mergeId: number
  keep: { status: string; note: string | null }
  merge: { status: string; note: string | null }
  loot: RawDetailRow[]
  accounts: RawDetailRow[]
}

/** 拆分快照：原场次原状态 + 被拆出的明细整行 + 新建的那条 id */
interface SplitSnapshot {
  op: 'split'
  sourceId: number
  newId: number
  source: { status: string; note: string | null }
  loot: RawDetailRow[]
  accounts: RawDetailRow[]
}

/**
 * 改金额快照：改之前的三个总额 + 状态 + 锁位。
 *
 * 撤销直接把三个数覆盖回去，不重算——`before` 里的数可能是上一次手改的结果，
 * 重算只会算出明细的和，反而把用户的第二次修改也一起抹掉。
 */
interface AdjustSnapshot {
  op: 'adjust'
  raidId: number
  field: AdjustField
  from: number
  to: number
  before: {
    income: number
    expense: number
    net: number
    status: string
    locked: number
  }
}

type Snapshot = MergeSnapshot | SplitSnapshot | AdjustSnapshot

const KIND_TEXT: Record<string, string> = {
  salary: '工资',
  subsidy: '补贴',
  trade: '交易',
  system: '系统收支',
  manual: '手动收支'
}

function nowIso(): string {
  return new Date().toISOString()
}

function readRaid(db: Db, id: number): RaidRow | undefined {
  return db
    .prepare(
      `SELECT id, character_id, dungeon_name, difficulty, started_at, player_count,
              include_in_stats, status, source, content_hash, note
       FROM raids WHERE id = ?`
    )
    .get(id) as RaidRow | undefined
}

/** 合并的前置条件；返回 null 表示可以合并 */
function mergeBlocker(keep: RaidRow, merge: RaidRow): string | null {
  if (keep.character_id !== merge.character_id) return '两场不是同一个角色，不能合并'
  if (keep.dungeon_name !== merge.dungeon_name) return '两场不是同一个副本，不能合并'
  if (keep.status !== 'draft' || merge.status !== 'draft') {
    return '只有草稿状态的场次可以合并（已确认或已排除的不动）'
  }
  const a = Date.parse(keep.started_at)
  const b = Date.parse(merge.started_at)
  if (Number.isNaN(a) || Number.isNaN(b)) return '场次时间缺失，无法判断是否同一场'
  if (Math.abs(a - b) > MERGE_WINDOW_MS) return '两场开始时间相差超过 2 小时，不是同一场'
  return null
}

function writeEditLog(
  db: Db,
  targetTable: string,
  targetId: number,
  before: Snapshot,
  after: Record<string, unknown>
): number {
  const info = db
    .prepare(
      `INSERT INTO edit_logs (target_table, target_id, action, before_json, after_json, created_at)
       VALUES (?, ?, 'update', ?, ?, ?)`
    )
    .run(targetTable, targetId, JSON.stringify(before), JSON.stringify(after), nowIso())
  return Number(info.lastInsertRowid)
}

function fail(error: unknown): EditResult {
  return { ok: false, reason: error instanceof Error ? error.message : String(error) }
}

/**
 * 把 `mergeId` 整场并入 `keepId`。
 * 只搬明细与重算，不删任何场次——被并入的那条留成 excluded + 备注，方便撤销与追溯。
 */
export function mergeRaids(db: Db, keepId: number, mergeId: number): EditResult {
  if (keepId === mergeId) return { ok: false, reason: '不能和自己合并' }
  const keep = readRaid(db, keepId)
  const merge = readRaid(db, mergeId)
  if (!keep || !merge) return { ok: false, reason: '场次不存在，可能已被删除' }

  const blocker = mergeBlocker(keep, merge)
  if (blocker) return { ok: false, reason: blocker }

  try {
    const logId = db.transaction((): number => {
      const loot = db.prepare('SELECT * FROM raid_loot WHERE raid_id = ?').all(mergeId) as RawDetailRow[]
      const accounts = db
        .prepare('SELECT * FROM raid_accounts WHERE raid_id = ?')
        .all(mergeId) as RawDetailRow[]

      const before: MergeSnapshot = {
        op: 'merge',
        keepId,
        mergeId,
        keep: { status: keep.status, note: keep.note },
        merge: { status: merge.status, note: merge.note },
        loot,
        accounts
      }

      db.prepare('UPDATE raid_loot SET raid_id = ? WHERE raid_id = ?').run(keepId, mergeId)
      db.prepare('UPDATE raid_accounts SET raid_id = ? WHERE raid_id = ?').run(keepId, mergeId)
      db.prepare('UPDATE raids SET status = ?, note = ?, updated_at = ? WHERE id = ?').run(
        'excluded',
        `已合并到 #${keepId}`,
        nowIso(),
        mergeId
      )
      db.prepare('UPDATE raids SET updated_at = ? WHERE id = ?').run(nowIso(), keepId)

      recomputeTotals(db, keepId)
      recomputeTotals(db, mergeId)

      return writeEditLog(db, 'raids', keepId, before, {
        op: 'merge',
        keepId,
        mergeId,
        movedLoot: loot.map((row) => row.id),
        movedAccounts: accounts.map((row) => row.id)
      })
    })()

    return { ok: true, logId, raidId: keepId }
  } catch (error) {
    return fail(error)
  }
}

/**
 * 从一场里拆出所选明细，新建一条草稿场次承接它们。
 *
 * 新场次 `content_hash` 必须是 NULL：`raids.content_hash` 上有部分唯一索引，
 * 而且这份新场次不是任何一份归档的完整映射，给它档案身份会让下次扫描误判重复。
 */
export function splitRaid(
  db: Db,
  raidId: number,
  lootIds: number[],
  accountIds: number[]
): EditResult {
  const source = readRaid(db, raidId)
  if (!source) return { ok: false, reason: '场次不存在，可能已被删除' }
  if (source.status === 'excluded') return { ok: false, reason: '已排除的场次不能拆分' }
  if (lootIds.length + accountIds.length === 0) return { ok: false, reason: '还没有选中任何明细' }

  try {
    const logId = db.transaction((): number => {
      const loot = pickRows(db, 'raid_loot', raidId, lootIds)
      const accounts = pickRows(db, 'raid_accounts', raidId, accountIds)

      const totalRows =
        Number(
          (db.prepare('SELECT COUNT(*) AS n FROM raid_loot WHERE raid_id = ?').get(raidId) as {
            n: number
          }).n
        ) +
        Number(
          (db.prepare('SELECT COUNT(*) AS n FROM raid_accounts WHERE raid_id = ?').get(raidId) as {
            n: number
          }).n
        )

      if (loot.length + accounts.length !== lootIds.length + accountIds.length) {
        throw new Error('选中的明细里有些已经不在这一场了，请刷新后重试')
      }
      if (loot.length + accounts.length >= totalRows) {
        throw new Error('不能把这一场的明细全部拆走，原场次会变成空的')
      }

      const info = db
        .prepare(
          `INSERT INTO raids (
             character_id, dungeon_name, difficulty, started_at, ended_at,
             player_count, player_count_confirmed, include_in_stats,
             status, source, source_file, content_hash,
             income_total, expense_total, net_total, note, created_at, updated_at
           ) VALUES (?, ?, ?, ?, NULL, ?, 0, ?, 'draft', ?, NULL, NULL, 0, 0, 0, ?, ?, ?)`
        )
        .run(
          source.character_id,
          source.dungeon_name,
          source.difficulty,
          source.started_at,
          source.player_count,
          source.include_in_stats,
          source.source,
          `由场次 #${raidId} 拆出`,
          nowIso(),
          nowIso()
        )
      const newId = Number(info.lastInsertRowid)

      for (const row of loot) {
        db.prepare('UPDATE raid_loot SET raid_id = ? WHERE id = ?').run(newId, row.id)
      }
      for (const row of accounts) {
        db.prepare('UPDATE raid_accounts SET raid_id = ? WHERE id = ?').run(newId, row.id)
      }

      // 拆分是结构性操作：明细都换过一轮了，旧的人工锁没有意义
      db.prepare('UPDATE raids SET totals_locked = 0 WHERE id = ?').run(raidId)
      recomputeTotals(db, raidId)
      recomputeTotals(db, newId)

      const before: SplitSnapshot = {
        op: 'split',
        sourceId: raidId,
        newId,
        source: { status: source.status, note: source.note },
        loot,
        accounts
      }

      return writeEditLog(db, 'raids', raidId, before, {
        op: 'split',
        sourceId: raidId,
        newId,
        movedLoot: loot.map((row) => row.id),
        movedAccounts: accounts.map((row) => row.id)
      })
    })()

    return { ok: true, logId, raidId }
  } catch (error) {
    return fail(error)
  }
}

/**
 * 行内改账：把一个场次的收入或支出改成用户给的值（E02-S4）。
 *
 * 为什么直接改总额而不是插一条调整明细：明细里的金额只能是非负数，
 * 收入从 2000 改到 1500 拿不出任何一条明细来解释这 -500。
 * 所以改完置 `totals_locked = 1`，`recomputeTotals()` 见到锁就跳过，
 * 用户改过的数不会被下一次导入或拆分悄悄改回去。
 */
export function adjustRaidTotals(
  db: Db,
  raidId: number,
  field: AdjustField,
  value: number
): EditResult {
  if (field !== 'income' && field !== 'expense') return { ok: false, reason: '只能改收入或支出' }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { ok: false, reason: '金额必须是不小于 0 的数字' }
  }
  if (value > MAX_ADJUST_AMOUNT) {
    return { ok: false, reason: '金额大得不像话，确认一下是不是多打了几位' }
  }

  const raid = db
    .prepare(
      `SELECT id, income_total AS income, expense_total AS expense, net_total AS net,
              status, totals_locked AS locked
       FROM raids WHERE id = ?`
    )
    .get(raidId) as
    | { id: number; income: number; expense: number; net: number; status: string; locked: number }
    | undefined
  if (!raid) return { ok: false, reason: '场次不存在，可能已被删除' }
  if (raid.status === 'excluded') return { ok: false, reason: '已排除的场次不改金额' }

  // 金额保留两位，避免浮点尾巴写进库
  const amount = Math.round(value * 100) / 100
  const current = field === 'income' ? raid.income : raid.expense
  if (amount === current) return { ok: false, reason: '金额没有变化' }

  const income = field === 'income' ? amount : raid.income
  const expense = field === 'expense' ? amount : raid.expense

  try {
    const logId = db.transaction((): number => {
      db.prepare(
        `UPDATE raids
         SET income_total = ?, expense_total = ?, net_total = ?,
             status = 'confirmed', totals_locked = 1, updated_at = ?
         WHERE id = ?`
      ).run(income, expense, income - expense, nowIso(), raidId)

      const before: AdjustSnapshot = {
        op: 'adjust',
        raidId,
        field,
        from: current,
        to: amount,
        before: {
          income: raid.income,
          expense: raid.expense,
          net: raid.net,
          status: raid.status,
          locked: raid.locked
        }
      }

      return writeEditLog(db, 'raids', raidId, before, {
        op: 'adjust',
        raidId,
        field,
        from: current,
        to: amount
      })
    })()

    return { ok: true, logId, raidId }
  } catch (error) {
    return fail(error)
  }
}

/** 取出属于该场、且 id 在名单里的整行；跨场或已消失的 id 会被忽略，由调用方比对数量 */
function pickRows(db: Db, table: 'raid_loot' | 'raid_accounts', raidId: number, ids: number[]): RawDetailRow[] {
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(', ')
  return db
    .prepare(`SELECT * FROM ${table} WHERE raid_id = ? AND id IN (${placeholders})`)
    .all(raidId, ...ids) as RawDetailRow[]
}

/** 撤销本身也写一条记录：target_table='edit_logs'、target_id=被撤销的那条 id */
function markUndone(db: Db, logId: number): void {
  db.prepare(
    `INSERT INTO edit_logs (target_table, target_id, action, before_json, after_json, created_at)
     VALUES ('edit_logs', ?, 'update', NULL, ?, ?)`
  ).run(logId, JSON.stringify({ undone: true }), nowIso())
}

function isUndone(db: Db, logId: number): boolean {
  const row = db
    .prepare("SELECT 1 AS hit FROM edit_logs WHERE target_table = 'edit_logs' AND target_id = ? LIMIT 1")
    .get(logId)
  return row !== undefined
}

/**
 * 撤销一次合并或拆分。
 *
 * 撤销拆分时如果新场次里已经混进了别的明细（用户后来手动记了账），拒绝——
 * 删掉那条场次会把用户后来记的东西一起抹掉。
 */
export function undoEdit(db: Db, logId: number): EditResult {
  const row = db
    .prepare('SELECT id, before_json FROM edit_logs WHERE id = ?')
    .get(logId) as { id: number; before_json: string | null } | undefined
  if (!row) return { ok: false, reason: '这条操作记录不存在' }
  if (isUndone(db, logId)) return { ok: false, reason: '这条操作已经撤销过了' }

  let snapshot: Snapshot
  try {
    snapshot = JSON.parse(row.before_json ?? '{}') as Snapshot
  } catch {
    return { ok: false, reason: '这条记录的原始数据已损坏，无法撤销' }
  }
  if (snapshot.op !== 'merge' && snapshot.op !== 'split' && snapshot.op !== 'adjust') {
    return { ok: false, reason: '这条记录不是可撤销的改账操作' }
  }

  try {
    db.transaction((): void => {
      if (snapshot.op === 'merge') {
        for (const item of snapshot.loot) {
          db.prepare('UPDATE raid_loot SET raid_id = ? WHERE id = ?').run(snapshot.mergeId, item.id)
        }
        for (const item of snapshot.accounts) {
          db.prepare('UPDATE raid_accounts SET raid_id = ? WHERE id = ?').run(
            snapshot.mergeId,
            item.id
          )
        }
        restoreRaid(db, snapshot.mergeId, snapshot.merge)
        restoreRaid(db, snapshot.keepId, snapshot.keep)
        recomputeTotals(db, snapshot.keepId)
        recomputeTotals(db, snapshot.mergeId)
      } else if (snapshot.op === 'split') {
        const leftover =
          Number(
            (db.prepare('SELECT COUNT(*) AS n FROM raid_loot WHERE raid_id = ?').get(snapshot.newId) as {
              n: number
            }).n
          ) +
          Number(
            (db
              .prepare('SELECT COUNT(*) AS n FROM raid_accounts WHERE raid_id = ?')
              .get(snapshot.newId) as { n: number }).n
          )
        if (leftover !== snapshot.loot.length + snapshot.accounts.length) {
          throw new Error('拆出的那场后来又加过明细，撤销会连带删掉它们，请先处理')
        }

        for (const item of snapshot.loot) {
          db.prepare('UPDATE raid_loot SET raid_id = ? WHERE id = ?').run(snapshot.sourceId, item.id)
        }
        for (const item of snapshot.accounts) {
          db.prepare('UPDATE raid_accounts SET raid_id = ? WHERE id = ?').run(
            snapshot.sourceId,
            item.id
          )
        }
        db.prepare('DELETE FROM raids WHERE id = ?').run(snapshot.newId)
        restoreRaid(db, snapshot.sourceId, snapshot.source)
        db.prepare('UPDATE raids SET totals_locked = 0 WHERE id = ?').run(snapshot.sourceId)
        recomputeTotals(db, snapshot.sourceId)
      } else {
        // 改金额的撤销：把三个数原样覆盖回去，不重算——before 可能就是上一次手改的结果
        db.prepare(
          `UPDATE raids
           SET income_total = ?, expense_total = ?, net_total = ?,
               status = ?, totals_locked = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          snapshot.before.income,
          snapshot.before.expense,
          snapshot.before.net,
          snapshot.before.status,
          snapshot.before.locked,
          nowIso(),
          snapshot.raidId
        )
      }

      markUndone(db, logId)
    })()

    const raidId =
      snapshot.op === 'merge'
        ? snapshot.keepId
        : snapshot.op === 'split'
          ? snapshot.sourceId
          : snapshot.raidId
    return { ok: true, logId, raidId }
  } catch (error) {
    return fail(error)
  }
}

function restoreRaid(db: Db, id: number, state: { status: string; note: string | null }): void {
  db.prepare('UPDATE raids SET status = ?, note = ?, updated_at = ? WHERE id = ?').run(
    state.status,
    state.note,
    nowIso(),
    id
  )
}

/** 一场副本的明细：掉落与收支合成一条时间线，最新在前 */
export function listRaidDetails(db: Db, raidId: number): RaidDetailRow[] {
  const loot = db
    .prepare(
      `SELECT id, item_name AS itemName, buyer, price, occurred_at AS occurredAt
       FROM raid_loot WHERE raid_id = ? ORDER BY id`
    )
    .all(raidId) as Array<{
    id: number
    itemName: string | null
    buyer: string | null
    price: number
    occurredAt: string | null
  }>

  const accounts = db
    .prepare(
      `SELECT id, character_name AS characterName, counterparty, direction, amount, kind,
              occurred_at AS occurredAt
       FROM raid_accounts WHERE raid_id = ? ORDER BY id`
    )
    .all(raidId) as Array<{
    id: number
    characterName: string
    counterparty: string | null
    direction: AccountDirection
    amount: number
    kind: string
    occurredAt: string | null
  }>

  return [
    ...loot.map<RaidDetailRow>((row) => ({
      kind: 'loot',
      id: row.id,
      label: row.itemName ?? '未命名物品',
      detail: row.buyer ?? '—',
      amount: row.price,
      direction: null,
      occurredAt: row.occurredAt ?? null
    })),
    ...accounts.map<RaidDetailRow>((row) => ({
      kind: 'account',
      id: row.id,
      label: KIND_TEXT[row.kind] ?? row.kind,
      detail: row.counterparty ?? row.characterName,
      amount: row.amount,
      direction: row.direction,
      occurredAt: row.occurredAt ?? null
    }))
  ]
}

/** 最近的操作记录：只列合并/拆分，撤销记录本身不出现 */
export function listRecentEdits(db: Db, limit = 20): EditLogEntry[] {
  const rows = db
    .prepare(
      `SELECT id, before_json AS beforeJson, created_at AS createdAt
       FROM edit_logs
       WHERE target_table = 'raids' AND before_json IS NOT NULL
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(limit) as Array<{ id: number; beforeJson: string; createdAt: string }>

  return rows.flatMap<EditLogEntry>((row) => {
    let snapshot: Snapshot
    try {
      snapshot = JSON.parse(row.beforeJson) as Snapshot
    } catch {
      return []
    }
    if (snapshot.op === 'adjust') {
      const label = snapshot.field === 'income' ? '收入' : '支出'
      return [
        {
          id: row.id,
          op: 'adjust',
          summary: `把场次 #${snapshot.raidId} 的${label}从 ${snapshot.from.toLocaleString(
            'zh-CN'
          )} 改成 ${snapshot.to.toLocaleString('zh-CN')}`,
          createdAt: row.createdAt,
          undone: isUndone(db, row.id)
        }
      ]
    }
    if (snapshot.op !== 'merge' && snapshot.op !== 'split') return []

    const count = snapshot.loot.length + snapshot.accounts.length
    const summary =
      snapshot.op === 'merge'
        ? `把场次 #${snapshot.mergeId} 并入 #${snapshot.keepId}（${count} 条明细）`
        : `从场次 #${snapshot.sourceId} 拆出 ${count} 条明细为 #${snapshot.newId}`

    return [
      {
        id: row.id,
        op: snapshot.op,
        summary,
        createdAt: row.createdAt,
        undone: isUndone(db, row.id)
      }
    ]
  })
}
