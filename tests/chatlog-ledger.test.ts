import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { describeDungeon } from '@main/services/chatlog-parse'
import { ChatlogLedger, contentHashOf, isoOf } from '@main/services/chatlog-ledger'
import type { ChatSignal } from '@main/services/chatlog-watcher'

/**
 * 入库口径的锚点：
 * 收入 = 每人底薪（不是拍团总收入），同场重算覆盖不新增，别人买的装备不进我的支出。
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const KEY = '432345564259376294@zhcn_hd'
const NAME = '叶无念'
const SERVER = '梦江南'

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-chatledger-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 句柄偶尔释放慢，不影响断言
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeLedger(handle: DatabaseHandle): ChatlogLedger {
  return new ChatlogLedger({
    getDb: () => handle.db,
    resolveCharacter: () => ({ name: NAME, server: SERVER })
  })
}

function settlementSignal(
  time: number,
  settlement: {
    totalGold: number
    subsidyGold: number
    payableGold: number
    headCount: number
    baseGold: number
  }
): ChatSignal {
  return {
    kind: 'settlement',
    characterKey: KEY,
    file: 'C:/fake/chatlog_beb1fc.v2.db',
    time,
    settlement
  }
}

const HERO = {
  totalGold: 705500,
  subsidyGold: 12500,
  payableGold: 693000,
  headCount: 25,
  baseGold: 27720
}

const NORMAL = {
  totalGold: 150700,
  subsidyGold: 0,
  payableGold: 150700,
  headCount: 21,
  baseGold: 7176
}

describe('结算入账', () => {
  it('收入记的是每人底薪，不是拍团总收入', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    const outcome = ledger.handle(settlementSignal(1796909519, HERO))

    expect(outcome.action).toBe('created')
    const raid = handle.db
      .prepare('SELECT income_total, expense_total, net_total, player_count, note FROM raids')
      .get() as Record<string, unknown>
    expect(raid.income_total).toBe(27720)
    expect(raid.expense_total).toBe(0)
    expect(raid.net_total).toBe(27720)
    expect(raid.player_count).toBe(25)
    expect(String(raid.note)).toContain('拍团总收入 705500 金')

    const account = handle.db
      .prepare('SELECT character_name, direction, amount, kind FROM raid_accounts')
      .all() as Array<Record<string, unknown>>
    expect(account).toHaveLength(1)
    expect(account[0].character_name).toBe(NAME)
    expect(account[0].amount).toBe(27720)
    expect(account[0].kind).toBe('salary')
  })

  it('角色档案顺手建好（区服来自在场库）', () => {
    const handle = makeDb()
    makeLedger(handle).handle(settlementSignal(1796909519, HERO))
    const character = handle.db
      .prepare('SELECT name, server, role_dir FROM characters')
      .get() as Record<string, unknown>
    expect(character.name).toBe(NAME)
    expect(character.server).toBe(SERVER)
    expect(character.role_dir).toBe(KEY)
  })

  it('10 人本也计入统计，人数不足门槛的排除', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(settlementSignal(1796900000, { ...NORMAL, headCount: 10 }))
    ledger.handle(settlementSignal(1796910000, { ...NORMAL, headCount: 5 }))
    const rows = handle.db
      .prepare('SELECT player_count, include_in_stats, status FROM raids ORDER BY started_at')
      .all() as Array<Record<string, unknown>>
    expect(rows[0].include_in_stats).toBe(1)
    expect(rows[1].include_in_stats).toBe(0)
    expect(rows[1].status).toBe('excluded')
  })
})

describe('同场重算', () => {
  it('五分钟内同人数同总额的第二条结算覆盖前一条，不新增一场', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    // 12-08 那场的真实两条：22:36 底薪 27872，22:37 补贴补录后底薪 23872
    const first = ledger.handle(
      settlementSignal(1796644660, { ...NORMAL, totalGold: 733800, headCount: 25, baseGold: 27872 })
    )
    const second = ledger.handle(
      settlementSignal(
        1796644720,
        { ...NORMAL, totalGold: 733800, headCount: 25, subsidyGold: 137000, baseGold: 23872 }
      )
    )

    expect(first.action).toBe('created')
    expect(second.action).toBe('updated')
    expect(second.raidId).toBe(first.raidId)

    const count = handle.db.prepare('SELECT COUNT(*) AS n FROM raids').get() as { n: number }
    expect(count.n).toBe(1)

    const raid = handle.db.prepare('SELECT income_total, note FROM raids').get() as Record<
      string,
      unknown
    >
    expect(raid.income_total).toBe(23872)
    expect(String(raid.note)).toContain('补贴 137000 金')

    // 明细整组重写：只剩一条底薪，不会挂着昨天的 27872
    const accounts = handle.db
      .prepare('SELECT amount FROM raid_accounts')
      .all() as Array<{ amount: number }>
    expect(accounts).toHaveLength(1)
    expect(accounts[0].amount).toBe(23872)
  })

  it('隔场的不同结算各自成账', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(settlementSignal(1796909519, HERO))
    ledger.handle(settlementSignal(1796909519 + 3600, NORMAL))
    const count = handle.db.prepare('SELECT COUNT(*) AS n FROM raids').get() as { n: number }
    expect(count.n).toBe(2)
  })

  it('重算时沿用首条的副本名与开场时间，不退回「未知副本」', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    // 第一轮：进本时的追加金广播给了副本名，开始时间比结算早两小时
    ledger.handle({
      kind: 'raid-name',
      characterKey: KEY,
      file: 'f',
      time: 1796637460,
      dungeon: describeDungeon('25人英雄洛阳之战')
    })
    const first = ledger.handle(settlementSignal(1796644660, HERO))
    // 第二条结算：缓冲已在第一条结算时清空
    const second = ledger.handle(
      settlementSignal(1796644720, { ...HERO, subsidyGold: 137000, baseGold: 23872 })
    )

    expect(second.action).toBe('updated')
    expect(second.raidId).toBe(first.raidId)
    const raid = handle.db.prepare('SELECT dungeon_name, difficulty, started_at, ended_at FROM raids').get() as Record<string, unknown>
    expect(raid.dungeon_name).toBe('25人英雄洛阳之战')
    expect(raid.difficulty).toBe('英雄')
    // 开场时间保留第一轮算出来的，不被第二条结算的结算时刻顶掉
    expect(String(raid.started_at)).toBe(isoOf(1796637460))
    expect(String(raid.ended_at)).toBe(isoOf(1796644720))
  })

  it('人工定过金额的账不被覆盖', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    const first = ledger.handle(settlementSignal(1796909519, HERO))
    handle.db.prepare('UPDATE raids SET totals_locked = 1 WHERE id = ?').run(first.raidId)
    const second = ledger.handle(settlementSignal(1796909519 + 30, { ...HERO, baseGold: 30000 }))
    expect(second.action).toBe('skipped')
    expect(second.reason).toBe('totals-locked')
    const raid = handle.db.prepare('SELECT income_total FROM raids').get() as { income_total: number }
    expect(raid.income_total).toBe(27720)
  })
})

describe('明细：补贴与竞拍支出', () => {
  it('补贴名单里有我就补一条收入', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle({
      kind: 'subsidy',
      characterKey: KEY,
      file: 'f',
      time: 1796909400,
      subsidy: { character: NAME, gold: 500, rawCost: '500金' }
    })
    ledger.handle({
      kind: 'subsidy',
      characterKey: KEY,
      file: 'f',
      time: 1796909410,
      subsidy: { character: '别人', gold: 3000, rawCost: '3000金' }
    })
    ledger.handle(settlementSignal(1796909519, HERO))

    const rows = handle.db
      .prepare('SELECT character_name, amount, kind FROM raid_accounts ORDER BY amount DESC')
      .all() as Array<Record<string, unknown>>
    expect(rows.filter((row) => row.kind === 'subsidy')).toHaveLength(1)
    const raid = handle.db.prepare('SELECT income_total FROM raids').get() as { income_total: number }
    expect(raid.income_total).toBe(27720 + 500)
  })

  it('自己买的装备记支出，别人买的不算', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle({
      kind: 'trade',
      characterKey: KEY,
      file: 'f',
      time: 1796909200,
      trade: { buyer: NAME, item: '朴磐囊', gold: 2000, rawCost: '2000金' }
    })
    ledger.handle({
      kind: 'trade',
      characterKey: KEY,
      file: 'f',
      time: 1796909210,
      trade: { buyer: '区长', item: '泽天陨铁', gold: 5000, rawCost: '5000金' }
    })
    ledger.handle(settlementSignal(1796909519, HERO))

    const raid = handle.db
      .prepare('SELECT income_total, expense_total, net_total FROM raids')
      .get() as Record<string, number>
    expect(raid.income_total).toBe(27720)
    expect(raid.expense_total).toBe(2000)
    expect(raid.net_total).toBe(25720)
  })

  it('0 金的成交不入明细（分配五行石、白送散件只是频道噪音）', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    for (const [index, gold] of [0, 0, 0, 300].entries()) {
      ledger.handle({
        kind: 'trade',
        characterKey: KEY,
        file: 'f',
        time: 1796909100 + index,
        trade: { buyer: NAME, item: '五行石（六级）', gold, rawCost: `${gold}金` }
      })
    }
    ledger.handle(settlementSignal(1796909519, HERO))

    const rows = handle.db
      .prepare('SELECT amount, kind FROM raid_accounts WHERE kind = ?')
      .all('trade') as Array<{ amount: number }>
    expect(rows).toHaveLength(1)
    expect(rows[0].amount).toBe(300)
  })
})

describe('副本名与时间', () => {
  it('用追加金广播里的副本名，并把开场时间提前到第一条消息', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle({
      kind: 'raid-name',
      characterKey: KEY,
      file: 'f',
      time: 1796906000,
      dungeon: describeDungeon('25人英雄洛阳之战')
    })
    ledger.handle(settlementSignal(1796909519, HERO))

    const raid = handle.db
      .prepare('SELECT dungeon_name, started_at, ended_at FROM raids')
      .get() as Record<string, string>
    expect(raid.dungeon_name).toBe('25人英雄洛阳之战')
    expect(raid.started_at).toBe(isoOf(1796906000))
    expect(raid.ended_at).toBe(isoOf(1796909519))
  })

  it('没有副本名时留可读的占位，不写空串', () => {
    const handle = makeDb()
    makeLedger(handle).handle(settlementSignal(1796909519, HERO))
    const raid = handle.db.prepare('SELECT dungeon_name FROM raids').get() as { dungeon_name: string }
    expect(raid.dungeon_name.length).toBeGreaterThan(0)
    expect(raid.dungeon_name).not.toBe('')
  })
})

describe('边界', () => {
  it('库没好时跳过而不是崩', () => {
    const ledger = new ChatlogLedger({ getDb: () => null })
    expect(ledger.handle(settlementSignal(1796909519, HERO))).toEqual({
      action: 'skipped',
      reason: 'no-db'
    })
  })

  it('content_hash 按角色与时间生成，同一场重算不会撞到别的场', () => {
    expect(contentHashOf(KEY, 1796909519)).toBe(contentHashOf(KEY, 1796909519))
    expect(contentHashOf(KEY, 1796909519)).not.toBe(contentHashOf(KEY, 1796909519 + 1))
    expect(contentHashOf(KEY, 1796909519)).toContain('chat:')
  })

  it('同一场总额变了也算重算（团长补钱后总额会跳）', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    const first = ledger.handle(
      settlementSignal(1796909560, { ...NORMAL, totalGold: 222800, headCount: 25, baseGold: 8912 })
    )
    const second = ledger.handle(
      settlementSignal(
        1796909573,
        { ...NORMAL, totalGold: 252800, headCount: 25, subsidyGold: 8912, baseGold: 10162 }
      )
    )
    expect(first.action).toBe('created')
    expect(second.action).toBe('updated')
    expect(second.raidId).toBe(first.raidId)
    const count = handle.db.prepare('SELECT COUNT(*) AS n FROM raids').get() as { n: number }
    expect(count.n).toBe(1)
    const raid = handle.db.prepare('SELECT income_total FROM raids').get() as { income_total: number }
    expect(raid.income_total).toBe(10162)
  })

  it('到账消息不单独入账（只用来核对底薪）', () => {
    const handle = makeDb()
    const outcome = makeLedger(handle).handle({
      kind: 'money-gain',
      characterKey: KEY,
      file: 'f',
      time: 1796909519,
      cents: 2772000
    })
    expect(outcome).toEqual({ action: 'skipped', reason: 'verify-only' })
    const count = handle.db.prepare('SELECT COUNT(*) AS n FROM raids').get() as { n: number }
    expect(count.n).toBe(0)
  })
})


