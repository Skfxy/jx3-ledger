import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import { isRangeReversed } from '@shared/date-range'
import type {
  CharacterRow,
  CharacterSchoolResult,
  DeleteResult,
  EditLogEntry,
  EditResult,
  ExportRequest,
  ExportResult,
  LedgerRowData,
  LedgerSummary,
  ManualRaidResult,
  PendingCharacter,
  RaidDetailData,
  RaidDetailRow,
  RaidExpenses,
  RaidFilter,
  RaidPage,
  StatisticsData
} from '@shared/types'
import { getDatabaseHandle } from '@main/database/runtime'
import { createManualRaid, getLedgerSummary, listRaids } from '@main/services/ledger-store'
import { listRaidExpenses, queryCharacters, queryRaids, queryStatistics } from '@main/services/ledger-query'
import { queryRaidDetail } from '@main/services/raid-detail'
import {
  adjustRaidTotals,
  listRaidDetails,
  listRecentEdits,
  mergeRaids,
  splitRaid,
  undoEdit
} from '@main/services/ledger-edit'
import { refreshTraySummary } from '@main/services/tray'
import { exportLedger } from '@main/services/export-ledger'
import {
  listUnconfirmedCharacters,
  setCharacterSchool
} from '@main/services/character-school'
import { setCharacterGold, setCharacterGoldIncluded } from '@main/services/character-gold'
import { deleteCharacter, deleteRaid } from '@main/services/ledger-delete'
import { getMainWindow } from '@main/window'

/**
 * 账本读取（E01-S7）与改账（E02-S1）。
 *
 * 读取失败返回空、不抛——界面要能正常渲染空态。
 * 改账必须返回判别式结果：失败原因要原样显示给用户，不能被 catch 吞掉。
 */
export function registerLedgerIpc(): void {
  ipcMain.handle(IPC.LEDGER_LIST, (): LedgerRowData[] => {
    const db = getDatabaseHandle()?.db
    if (!db) return []
    try {
      return listRaids(db)
    } catch (error) {
      console.error('[ledger] 读取列表失败:', error)
      return []
    }
  })

  ipcMain.handle(IPC.CHARACTER_LIST, (): CharacterRow[] => {
    const db = getDatabaseHandle()?.db
    if (!db) return []
    try {
      return queryCharacters(db)
    } catch (error) {
      console.error('[character] 读取角色失败:', error)
      return []
    }
  })

  ipcMain.handle(IPC.CHARACTER_SCHOOL_PENDING, (): PendingCharacter[] => {
    const db = getDatabaseHandle()?.db
    if (!db) return []
    try {
      return listUnconfirmedCharacters(db)
    } catch (error) {
      console.error('[character] 读待确认心法失败:', error)
      return []
    }
  })

  ipcMain.handle(IPC.CHARACTER_SCHOOL_SET, (_event, payload: unknown): CharacterSchoolResult => {
    const db = getDatabaseHandle()?.db
    if (!db) return { ok: false, reason: 'not-found' }

    // 渲染层传来的一切都当不可信：id 必须是正整数，心法必须是字符串
    const input = (payload ?? {}) as { characterId?: unknown; school?: unknown }
    const characterId = Number(input.characterId)
    if (!Number.isInteger(characterId) || characterId <= 0) {
      return { ok: false, reason: 'not-found' }
    }
    if (typeof input.school !== 'string') return { ok: false, reason: 'unknown-school' }

    try {
      return setCharacterSchool(db, { characterId, school: input.school })
    } catch (error) {
      console.error('[character] 写心法失败:', error)
      return { ok: false, reason: 'not-found' }
    }
  })

  ipcMain.handle(IPC.CHARACTER_GOLD_SET, (_event, payload: unknown) => {
    const db = getDatabaseHandle()?.db
    if (!db) return { ok: false, reason: 'not-found' }
    const input = (payload ?? {}) as { characterId?: unknown; gold?: unknown }
    const characterId = Number(input.characterId)
    if (!Number.isInteger(characterId) || characterId <= 0) {
      return { ok: false, reason: 'not-found' }
    }
    const gold = Number(input.gold)
    if (!Number.isInteger(gold) || gold < 0) return { ok: false, reason: 'invalid-gold' }
    try {
      const result = setCharacterGold(db, { characterId, gold })
      if (result.ok) notifyLedgerChanged()
      return result
    } catch (error) {
      console.error('[character] 写金币失败:', error)
      return { ok: false, reason: 'not-found' }
    }
  })

  ipcMain.handle(IPC.CHARACTER_GOLD_INCLUDED_SET, (_event, payload: unknown) => {
    const db = getDatabaseHandle()?.db
    if (!db) return { ok: false, reason: 'not-found' }
    const input = (payload ?? {}) as { characterId?: unknown; included?: unknown }
    const characterId = Number(input.characterId)
    if (!Number.isInteger(characterId) || characterId <= 0) {
      return { ok: false, reason: 'not-found' }
    }
    if (typeof input.included !== 'boolean') return { ok: false, reason: 'not-found' }
    try {
      const result = setCharacterGoldIncluded(db, { characterId, included: input.included })
      if (result.ok) notifyLedgerChanged()
      return result
    } catch (error) {
      console.error('[character] 写金币合计开关失败:', error)
      return { ok: false, reason: 'not-found' }
    }
  })

  ipcMain.handle(IPC.STATS_OVERVIEW, (_event, filter: unknown): StatisticsData => {
    const empty: StatisticsData = {
      overview: {
        raidCount: 0,
        incomeTotal: 0,
        expenseTotal: 0,
        netTotal: 0,
        avgNet: 0,
        firstAt: null,
        lastAt: null
      },
      byDungeon: [],
      byCharacter: [],
      byMonth: [],
      byMonthByCharacter: []
    }
    const db = getDatabaseHandle()?.db
    if (!db) return empty
    try {
      return queryStatistics(db, readRange(filter))
    } catch (error) {
      console.error('[stats] 读取统计失败:', error)
      return empty
    }
  })

  ipcMain.handle(IPC.LEDGER_QUERY, (_event, filter: unknown): RaidPage => {
    const pageSize = 50
    const empty: RaidPage = {
      rows: [],
      total: 0,
      page: 1,
      pageSize,
      aggregates: { count: 0, incomeTotal: 0, expenseTotal: 0, netTotal: 0 },
      facets: { characters: [], dungeons: [] }
    }
    const db = getDatabaseHandle()?.db
    if (!db) return empty
    try {
      return queryRaids(db, isPlainObject(filter) ? (filter as RaidFilter) : {})
    } catch (error) {
      console.error('[ledger] 查询失败:', error)
      return empty
    }
  })

  ipcMain.handle(IPC.LEDGER_EXPORT, async (_event, payload: unknown): Promise<ExportResult> => {
    const request = (isPlainObject(payload) ? payload : {}) as Partial<ExportRequest>
    const format = request.format
    if (format !== 'csv' && format !== 'xlsx' && format !== 'png') {
      return { ok: false, error: '不支持的导出格式' }
    }
    const filter = isPlainObject(request.filter) ? (request.filter as ExportRequest['filter']) : {}
    // 导出可能写文件、也可能弹窗，失败原因原样带回渲染层，不在这里吞掉
    return exportLedger(getDatabaseHandle()?.db ?? null, { format, filter })
  })

  ipcMain.handle(IPC.LEDGER_SUMMARY, (): LedgerSummary => {
    const empty: LedgerSummary = { raidCount: 0, incomeTotal: 0, expenseTotal: 0, netTotal: 0 }
    const db = getDatabaseHandle()?.db
    if (!db) return empty
    try {
      return getLedgerSummary(db)
    } catch (error) {
      console.error('[ledger] 读取汇总失败:', error)
      return empty
    }
  })

  ipcMain.handle(IPC.LEDGER_RAID_DETAILS, (_event, raidId: unknown): RaidDetailRow[] => {
    const db = getDatabaseHandle()?.db
    if (!db || !isId(raidId)) return []
    try {
      return listRaidDetails(db, raidId)
    } catch (error) {
      console.error('[ledger] 读取明细失败:', error)
      return []
    }
  })

  ipcMain.handle(IPC.LEDGER_RAID_DETAIL, (_event, raidId: unknown): RaidDetailData | null => {
    const db = getDatabaseHandle()?.db
    if (!db || !isId(raidId)) return null
    try {
      return queryRaidDetail(db, raidId)
    } catch (error) {
      console.error('[ledger] 读取场次详情失败:', error)
      return null
    }
  })

  ipcMain.handle(IPC.LEDGER_RAID_EXPENSES, (_event, raidId: unknown): RaidExpenses => {
    const empty: RaidExpenses = { items: [], total: 0 }
    const db = getDatabaseHandle()?.db
    if (!db || !isId(raidId)) return empty
    try {
      return listRaidExpenses(db, raidId)
    } catch (error) {
      console.error('[ledger] 读取支出明细失败:', error)
      return empty
    }
  })

  ipcMain.handle(
    IPC.LEDGER_ADJUST,
    (_event, raidId: unknown, field: unknown, value: unknown): EditResult => {
      const db = getDatabaseHandle()?.db
      if (!db) return { ok: false, reason: '数据库还没就绪' }
      if (!isId(raidId)) return { ok: false, reason: '参数不合法' }
      if (field !== 'income' && field !== 'expense') return { ok: false, reason: '参数不合法' }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { ok: false, reason: '金额必须是不小于 0 的数字' }
      }
      const result = adjustRaidTotals(db, raidId, field, value)
      if (result.ok) notifyLedgerChanged()
      return result
    }
  )

  ipcMain.handle(IPC.LEDGER_MERGE, (_event, keepId: unknown, mergeId: unknown): EditResult => {
    const db = getDatabaseHandle()?.db
    if (!db) return { ok: false, reason: '数据库还没就绪' }
    if (!isId(keepId) || !isId(mergeId)) return { ok: false, reason: '参数不合法' }
    const result = mergeRaids(db, keepId, mergeId)
    if (result.ok) notifyLedgerChanged()
    return result
  })

  ipcMain.handle(
    IPC.LEDGER_SPLIT,
    (_event, raidId: unknown, lootIds: unknown, accountIds: unknown): EditResult => {
      const db = getDatabaseHandle()?.db
      if (!db) return { ok: false, reason: '数据库还没就绪' }
      if (!isId(raidId) || !isIdList(lootIds) || !isIdList(accountIds)) {
        return { ok: false, reason: '参数不合法' }
      }
      const result = splitRaid(db, raidId, lootIds, accountIds)
      if (result.ok) notifyLedgerChanged()
      return result
    }
  )

  ipcMain.handle(IPC.LEDGER_UNDO, (_event, logId: unknown): EditResult => {
    const db = getDatabaseHandle()?.db
    if (!db) return { ok: false, reason: '数据库还没就绪' }
    if (!isId(logId)) return { ok: false, reason: '参数不合法' }
    const result = undoEdit(db, logId)
    if (result.ok) notifyLedgerChanged()
    return result
  })

  ipcMain.handle(IPC.LEDGER_RECENT_EDITS, (): EditLogEntry[] => {
    const db = getDatabaseHandle()?.db
    if (!db) return []
    try {
      return listRecentEdits(db)
    } catch (error) {
      console.error('[ledger] 读取操作记录失败:', error)
      return []
    }
  })

  ipcMain.handle(IPC.LEDGER_DELETE, (_event, raidId: unknown): DeleteResult => {
    const db = getDatabaseHandle()?.db
    if (!db) return { ok: false, reason: '数据库还没就绪' }
    if (!isId(raidId)) return { ok: false, reason: '参数不合法' }
    try {
      const result = deleteRaid(db, raidId)
      if (result.ok) notifyLedgerChanged()
      return result
    } catch (error) {
      console.error('[ledger] 删除账目失败:', error)
      return { ok: false, reason: '删除账目失败，详情见日志' }
    }
  })

  ipcMain.handle(IPC.CHARACTER_DELETE, (_event, characterId: unknown): DeleteResult => {
    const db = getDatabaseHandle()?.db
    if (!db) return { ok: false, reason: '数据库还没就绪' }
    if (!isId(characterId)) return { ok: false, reason: '参数不合法' }
    try {
      const result = deleteCharacter(db, characterId)
      if (result.ok) notifyLedgerChanged()
      return result
    } catch (error) {
      console.error('[character] 删除角色失败:', error)
      return { ok: false, reason: '删除角色失败，详情见日志' }
    }
  })

  ipcMain.handle(IPC.LEDGER_MANUAL_CREATE, (_event, input: unknown): ManualRaidResult => {
    const db = getDatabaseHandle()?.db
    if (!db) return { ok: false, reason: '数据库还没就绪' }
    if (!isPlainObject(input)) return { ok: false, reason: '参数不合法' }

    // 渲染层传来的东西一律当不可信输入：类型不对就当空，交给服务层统一报错
    const text = (key: string): string => (typeof input[key] === 'string' ? (input[key] as string) : '')
    const money = (key: string): number =>
      typeof input[key] === 'number' ? (input[key] as number) : Number.NaN

    const result = createManualRaid(db, {
      characterName: text('characterName'),
      server: text('server'),
      school: text('school'),
      dungeonName: text('dungeonName'),
      startedAt: text('startedAt'),
      income: money('income'),
      expense: money('expense'),
      note: text('note')
    })
    if (result.ok) notifyLedgerChanged()
    return result
  })
}

/** 正整数主键校验：渲染层传来的东西一律当不可信输入 */
function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isIdList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isId)
}

/** 查询条件只接受普通对象；数组、null、字符串一律当没传 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 统计区间：只认长度合理且能被解析成日期的字符串。
 * 起止颠倒时整段作废——退回全区间，比给出一个空结果更像"没筛过"。
 */
function readRange(input: unknown): { from?: string; to?: string } {
  if (!isPlainObject(input)) return {}

  const pick = (key: 'from' | 'to'): string | undefined => {
    const raw = input[key]
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 40) return undefined
    return Number.isNaN(Date.parse(raw)) ? undefined : raw
  }

  const from = pick('from')
  const to = pick('to')
  if (isRangeReversed(from, to)) return {}
  return { from, to }
}

/** 主进程导入完成后通知界面刷新；窗口还没建好时静默跳过 */
export function notifyLedgerChanged(): void {
  // 顺手刷新托盘 tooltip：它是"不打开窗口也能看见今天赚了多少"的唯一地方
  refreshTraySummary()

  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(IPC.LEDGER_CHANGED)
}

