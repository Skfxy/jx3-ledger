import type Database from 'better-sqlite3'
import type { EditResult } from '@shared/types'

/**
 * 行内改账：把一个场次的收入或支出改成用户给的值。
 *
 * 为什么直接改总额而不是插一条调整明细：明细里的金额只能是非负数，
 * 收入从 2000 改到 1500 拿不出任何一条明细来解释这 -500。
 * 所以改完置 `totals_locked = 1`，`recomputeTotals()` 见到锁就跳过，
 * 用户改过的数不会被下一次自动记账悄悄改回去。
 */

type Db = Database.Database

/** 行内改账只能改这两个数：净额是算出来的，不单独给入口 */
export type AdjustField = 'income' | 'expense'

/** 单场金额上限：拦的是手滑多打几位，不是业务规则 */
const MAX_ADJUST_AMOUNT = 1_000_000_000

/** 改金额快照：改之前的三个总额 + 状态 + 锁位，只作审计留痕 */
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

function nowIso(): string {
  return new Date().toISOString()
}

function writeEditLog(db: Db, raidId: number, before: AdjustSnapshot, after: Record<string, unknown>): number {
  const info = db
    .prepare(
      `INSERT INTO edit_logs (target_table, target_id, action, before_json, after_json, created_at)
       VALUES ('raids', ?, 'update', ?, ?, ?)`
    )
    .run(raidId, JSON.stringify(before), JSON.stringify(after), nowIso())
  return Number(info.lastInsertRowid)
}

function fail(error: unknown): EditResult {
  return { ok: false, reason: error instanceof Error ? error.message : String(error) }
}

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

      return writeEditLog(db, raidId, before, {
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