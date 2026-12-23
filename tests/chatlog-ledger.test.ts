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
 * 入库口径的锚点（2026-12-14 脱敏后）：
 * 收入 = 结算信号之后第一条「你获得：N」的到账；支出 = 本角色的「你花费…」；
 * 没到账的场次不建账；别人买的、别人拿的钱一律不进我的账。
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const KEY = '432345564259376294@zhcn_hd'
const NAME = '叶无念'
const SERVER = '梦江南'
const FILE = 'C:/fake/chatlog_beb1fc.v2.db'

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

function raidStart(time: number): ChatSignal {
  return { kind: 'raid-start', characterKey: KEY, file: FILE, time }
}

function raidName(time: number, name: string): ChatSignal {
  return { kind: 'raid-name', characterKey: KEY, file: FILE, time, dungeon: describeDungeon(name) }
}

function settleRequest(time: number): ChatSignal {
  return { kind: 'settle-request', characterKey: KEY, file: FILE, time }
}

function moneyGain(time: number, cents: number): ChatSignal {
  return { kind: 'money-gain', characterKey: KEY, file: FILE, time, cents }
}

function purchase(time: number, item: string, gold: number): ChatSignal {
  return {
    kind: 'self-purchase',
    characterKey: KEY,
    file: FILE,
    time,
    purchase: { item, gold, rawCost: `${gold}金` }
  }
}

/** 12-14 那场的真实时间线（秒），收入 16888 金、支出 13100 金 */
const T_START = 1797256028 // 2026-12-14 21:47:08
const T_SETTLE = 1797260024 // 22:53:44
const T_GAIN = 1797260054 // 22:54:14

function playRealRaid(ledger: ChatlogLedger): void {
  ledger.handle(raidStart(T_START))
  ledger.handle(raidName(T_START + 60, '25人英雄洛阳之战'))
  ledger.handle(purchase(T_START + 3793, '凌峦囊', 3000))
  ledger.handle(purchase(T_START + 3808, '河清砂·暗器（破防）', 100))
  ledger.handle(purchase(T_START + 3872, '元元衣·霸刀', 10000))
  ledger.handle(settleRequest(T_SETTLE))
  ledger.handle(moneyGain(T_GAIN, 1688800))
}

describe('场次三段式：进本 → 结算信号 → 到账', () => {
  it('12-14 那场按到账 16888 金入账，支出 13100 金', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidStart(T_START))
    ledger.handle(raidName(T_START + 60, '25人英雄洛阳之战'))
    ledger.handle(purchase(T_START + 3793, '凌峦囊', 3000))
    ledger.handle(purchase(T_START + 3808, '河清砂·暗器（破防）', 100))
    ledger.handle(purchase(T_START + 3872, '元元衣·霸刀', 10000))
    ledger.handle(settleRequest(T_SETTLE))
    const outcome = ledger.handle(moneyGain(T_GAIN, 1688800))
    expect(outcome).toMatchObject({
      action: 'created',
      characterName: NAME,
      dungeonName: '25人英雄洛阳之战',
      eventAt: T_GAIN
    })

    const raids = handle.db.prepare('SELECT * FROM raids').all() as Array<Record<string, unknown>>
    expect(raids).toHaveLength(1)
    const raid = raids[0]
    expect(raid.income_total).toBe(16888)
    expect(raid.expense_total).toBe(13100)
    expect(raid.net_total).toBe(3788)
    expect(raid.dungeon_name).toBe('25人英雄洛阳之战')
    expect(raid.started_at).toBe(isoOf(T_START))
    expect(raid.ended_at).toBe(isoOf(T_GAIN))
    expect(raid.source).toBe('auto')
    expect(raid.include_in_stats).toBe(1)
    expect(raid.player_count).toBeNull()
    expect(raid.note).toBeNull()

    const accounts = handle.db
      .prepare('SELECT direction, amount, kind FROM raid_accounts ORDER BY amount DESC')
      .all() as Array<{ direction: string; amount: number; kind: string }>
    expect(accounts).toHaveLength(4)
    expect(accounts.filter((row) => row.direction === 'income')).toEqual([
      { direction: 'income', amount: 16888, kind: 'salary' }
    ])
    expect(accounts.filter((row) => row.direction === 'expense').map((row) => row.amount)).toEqual([
      10000, 3000, 100
    ])
  })

  it('结算信号前没有进本消息也能收口，副本名借用最近一次', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidName(T_START, '25人英雄洛阳之战'))
    ledger.handle(settleRequest(T_SETTLE))
    ledger.handle(moneyGain(T_GAIN, 717600))

    const raid = handle.db.prepare('SELECT dungeon_name, income_total FROM raids').get() as {
      dungeon_name: string
      income_total: number
    }
    expect(raid.dungeon_name).toBe('25人英雄洛阳之战')
    expect(raid.income_total).toBe(7176)
  })

  it('到账落在 180 秒之外就不算这一场', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidStart(T_START))
    ledger.handle(settleRequest(T_SETTLE))
    const outcome = ledger.handle(moneyGain(T_SETTLE + 181, 1688800))

    expect(outcome.action).toBe('skipped')
    expect(outcome.reason).toBe('too-late')
    expect(handle.db.prepare('SELECT COUNT(*) AS c FROM raids').get()).toEqual({ c: 0 })
  })

  it('拾取到账（没有结算信号）不建账', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidStart(T_START))
    const outcome = ledger.handle(moneyGain(T_SETTLE - 3600, 1000))

    expect(outcome.reason).toBe('no-pending')
    expect(handle.db.prepare('SELECT COUNT(*) AS c FROM raids').get()).toEqual({ c: 0 })
  })

  it('团长直接发工资（没有结算信号）：大额独立到账按副本收口', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidStart(T_START))
    ledger.handle(raidName(T_START + 60, '10人普通洛阳之战'))
    const outcome = ledger.handle(moneyGain(T_SETTLE, 97000))

    expect(outcome.action).toBe('created')
    const raid = handle.db
      .prepare('SELECT dungeon_name, income_total, ended_at FROM raids')
      .get() as { dungeon_name: string; income_total: number; ended_at: string }
    expect(raid.dungeon_name).toBe('10人普通洛阳之战')
    expect(raid.income_total).toBe(970)
    expect(raid.ended_at).toBe(isoOf(T_SETTLE))
  })

  it('没有进本消息但最近有副本名，直接发工资也能兜底收口', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidName(T_START, '25人普通洛阳之战'))
    const outcome = ledger.handle(moneyGain(T_START + 1200, 97000))

    expect(outcome.action).toBe('created')
    const raid = handle.db
      .prepare('SELECT dungeon_name, income_total FROM raids')
      .get() as { dungeon_name: string; income_total: number }
    expect(raid.dungeon_name).toBe('25人普通洛阳之战')
    expect(raid.income_total).toBe(970)
  })

  it('直接发工资：奖励批次里的到账不算工资', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidStart(T_START))
    ledger.handle(raidName(T_START + 60, '25人普通洛阳之战'))
    const outcome = ledger.handle({
      ...moneyGain(T_SETTLE, 104167),
      rewardBundle: true
    })

    expect(outcome.reason).toBe('no-pending')
    expect(handle.db.prepare('SELECT COUNT(*) AS c FROM raids').get()).toEqual({ c: 0 })
  })

  it('直接发工资：开场不满 5 分钟或没有副本名不收口', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)

    ledger.handle(raidStart(T_START))
    ledger.handle(raidName(T_START + 10, '25人普通洛阳之战'))
    expect(ledger.handle(moneyGain(T_START + 120, 97000)).reason).toBe('no-pending')

    ledger.handle(raidStart(T_SETTLE))
    expect(ledger.handle(moneyGain(T_SETTLE + 400, 97000)).reason).toBe('no-pending')
    expect(handle.db.prepare('SELECT COUNT(*) AS c FROM raids').get()).toEqual({ c: 0 })
  })
})

describe('支出', () => {
  it('收口后 10 分钟内的尾款仍补进同一场', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    playRealRaid(ledger)
    ledger.handle(purchase(T_GAIN + 92, '击明戒', 1000))

    const raid = handle.db.prepare('SELECT id, expense_total FROM raids').get() as {
      id: number
      expense_total: number
    }
    expect(raid.expense_total).toBe(14100)
    const rows = handle.db
      .prepare("SELECT COUNT(*) AS c FROM raid_accounts WHERE raid_id = ? AND direction = 'expense'")
      .get(raid.id)
    expect(rows).toEqual({ c: 4 })
  })

  it('收口 10 分钟以后的支出不再挂到上一场', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    playRealRaid(ledger)
    const outcome = ledger.handle(purchase(T_GAIN + 601, '击明戒', 1000))

    expect(outcome.reason).toBe('tail-expired')
    const raid = handle.db.prepare('SELECT expense_total FROM raids').get() as { expense_total: number }
    expect(raid.expense_total).toBe(13100)
  })

  it('0 金的分配不记账', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidStart(T_START))
    expect(ledger.handle(purchase(T_START + 10, '五行石', 0)).reason).toBe('zero-gold')
  })
})

describe('去重与重算', () => {
  it('同一场喂两遍不新增', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    playRealRaid(ledger)
    playRealRaid(ledger)

    expect(handle.db.prepare('SELECT COUNT(*) AS c FROM raids').get()).toEqual({ c: 1 })
    expect(handle.db.prepare('SELECT COUNT(*) AS c FROM raid_accounts').get()).toEqual({ c: 4 })
  })

  it('content_hash 由角色与收口秒组成', () => {
    expect(contentHashOf(KEY, T_GAIN)).toBe(`chat:${KEY}:${T_GAIN}`)
  })

  it('锁定账不覆盖', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    playRealRaid(ledger)
    handle.db.prepare('UPDATE raids SET totals_locked = 1').run()

    // 再走一遍同一场：新开一次会话，收口时间一样，命中同一条锁定账
    ledger.handle(raidStart(T_START))
    ledger.handle(settleRequest(T_SETTLE))
    const outcome = ledger.handle(moneyGain(T_GAIN, 1688800))
    expect(outcome.reason).toBe('totals-locked')
  })
})

describe('旧库：团长广播的底薪', () => {
  const legacySettlement: ChatSignal = {
    kind: 'settlement',
    characterKey: KEY,
    file: FILE,
    time: T_SETTLE,
    settlement: {
      totalGold: 705500,
      subsidyGold: 12500,
      payableGold: 693000,
      headCount: 25,
      baseGold: 27720
    }
  }

  it('广播只当预告，收入仍记到账金额', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidStart(T_START))
    ledger.handle(raidName(T_START + 60, '25人普通白帝江关'))
    ledger.handle(legacySettlement)
    ledger.handle(moneyGain(T_SETTLE + 270, 5262400))

    const raid = handle.db.prepare('SELECT income_total, dungeon_name FROM raids').get() as {
      income_total: number
      dungeon_name: string
    }
    expect(raid.income_total).toBe(52624)
    expect(raid.dungeon_name).toBe('25人普通白帝江关')
  })

  it('广播之后一直没有到账就不建账', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    ledger.handle(raidStart(T_START))
    ledger.handle(legacySettlement)

    expect(handle.db.prepare('SELECT COUNT(*) AS c FROM raids').get()).toEqual({ c: 0 })
  })
})

describe('其它信号', () => {
  it('身份信号不写账', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    const outcome = ledger.handle({
      kind: 'identity',
      characterKey: KEY,
      file: FILE,
      time: T_START,
      self: { name: NAME, server: SERVER }
    })
    expect(outcome.action).toBe('skipped')
    expect(handle.db.prepare('SELECT COUNT(*) AS c FROM raids').get()).toEqual({ c: 0 })
  })

  it('没有数据库时安静跳过', () => {
    const ledger = new ChatlogLedger({ getDb: () => null })
    ledger.handle(raidStart(T_START))
    ledger.handle(settleRequest(T_SETTLE))
    const outcome = ledger.handle(moneyGain(T_GAIN, 1688800))
    expect(outcome.action).toBe('skipped')
    expect(outcome.reason).toBe('no-db')
  })
})
