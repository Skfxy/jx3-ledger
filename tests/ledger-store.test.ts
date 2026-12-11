import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import type { ParsedAccount, ParsedArchive, ParsedLoot } from '@main/services/gkp-parse'
import {
  countRaids,
  ensureRaidFromFile,
  getLedgerSummary,
  getTodaySummary,
  hasContentHash,
  importArchive,
  listRaids,
  serverFromLabel
} from '@main/services/ledger-store'
import type { ImportMeta } from '@main/services/ledger-store'

/**
 * 入库层的测试全部用真实 SQLite 临时库 + 真实迁移文件。
 * 要证的不是"能写进去"，而是：重复写不产生重复账、事务失败不留半条、汇总口径不被 System 污染。
 */

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-store-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), REAL_MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 上句柄偶发未释放，不影响断言结论
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function loot(overrides: Partial<ParsedLoot> = {}): ParsedLoot {
  return {
    recordKey: 'r1',
    itemName: '玄晶',
    quality: 5,
    sourceNpc: '李复',
    buyer: '素霏',
    price: 3000,
    category: 'loot',
    nUiId: 1001,
    occurredAt: '2026-12-07T20:44:00+08:00',
    ...overrides
  }
}

function account(overrides: Partial<ParsedAccount> = {}): ParsedAccount {
  return {
    recordKey: 'a1',
    characterName: '素霏',
    counterparty: '素霏',
    direction: 'income',
    amount: 1200,
    kind: 'trade',
    mapId: 1001,
    occurredAt: '2026-12-07T20:45:00+08:00',
    ...overrides
  }
}

function archive(overrides: Partial<ParsedArchive> = {}): ParsedArchive {
  return {
    fileName: '2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat',
    container: 'text',
    startedAt: '2026-12-07T20:43:37+08:00',
    dungeonName: '25人英雄洛阳之战',
    gkpMap: '决战天策府',
    gkpTime: 1791453817,
    loot: [loot()],
    accounts: [account()],
    participants: ['素霏'],
    text: 'return { }',
    bufferHash: 'hash-1',
    textHash: 'text-1',
    rawRecordCount: 1,
    rawAccountCount: 1,
    warnings: [],
    ...overrides
  }
}

function meta(overrides: Partial<ImportMeta> = {}): ImportMeta {
  return {
    sourcePath: 'G:\\SeasunGame\\Game\\JX3\\bin\\zhcn_hd\\interface\\MY#DATA\\su\\userdata\\gkp\\a.gkp.jx3dat',
    characterLabel: '198158383609986661@zhcn_hd/素霏',
    contentHash: 'hash-1',
    ...overrides
  }
}

function count(db: DatabaseHandle, sql: string): number {
  const row = db.db.prepare(sql).get() as { count: number }
  return row.count
}

describe('importArchive · 基本写入', () => {
  it('一份归档写出一场次、角色、明细与汇总', () => {
    const db = makeDb()
    const outcome = importArchive(db.db, archive(), meta())
    expect(outcome.status).toBe('success')

    expect(count(db, 'SELECT COUNT(*) AS count FROM raids')).toBe(1)
    expect(count(db, 'SELECT COUNT(*) AS count FROM characters')).toBe(1)
    expect(count(db, 'SELECT COUNT(*) AS count FROM raid_loot')).toBe(1)
    expect(count(db, 'SELECT COUNT(*) AS count FROM raid_accounts')).toBe(1)

    const raid = db.db.prepare('SELECT * FROM raids').get() as Record<string, unknown>
    expect(raid.dungeon_name).toBe('25人英雄洛阳之战')
    expect(raid.difficulty).toBe('英雄')
    expect(raid.status).toBe('draft')
    expect(raid.source).toBe('auto')
    expect(raid.income_total).toBe(1200)
    expect(raid.expense_total).toBe(0)
    expect(raid.net_total).toBe(1200)
    expect(raid.content_hash).toBe('hash-1')

    const character = db.db.prepare('SELECT * FROM characters').get() as Record<string, unknown>
    expect(character.name).toBe('素霏')
    expect(character.server).toBe('未知')
    expect(character.role_dir).toBe('198158383609986661@zhcn_hd/素霏')
  })

  it('同内容再导入两次 → 只有 1 条场次、import_logs 记 2 条 duplicate', () => {
    const db = makeDb()
    expect(importArchive(db.db, archive(), meta()).status).toBe('success')

    const second = importArchive(db.db, archive(), meta())
    const third = importArchive(db.db, archive(), meta())
    expect(second.status).toBe('duplicate')
    expect(third.status).toBe('duplicate')

    expect(count(db, 'SELECT COUNT(*) AS count FROM raids')).toBe(1)
    expect(
      count(db, "SELECT COUNT(*) AS count FROM import_logs WHERE status = 'success'")
    ).toBe(1)
    expect(
      count(db, "SELECT COUNT(*) AS count FROM import_logs WHERE status = 'duplicate'")
    ).toBe(2)
  })

  it('改名后的同一份内容不会新增（content_hash 命中）', () => {
    const db = makeDb()
    importArchive(db.db, archive(), meta())
    const renamed = importArchive(
      db.db,
      archive({ fileName: '2026-12-07-20-43-37-1_25人英雄洛阳之战.gkp.jx3dat' }),
      meta({ sourcePath: 'G:\\other\\copied.gkp.jx3dat' })
    )
    expect(renamed.status).toBe('duplicate')
    expect(renamed).toMatchObject({ reason: 'content-hash' })
    expect(countRaids(db.db)).toBe(1)
    expect(hasContentHash(db.db, 'hash-1')).toBe(true)
  })

  it('同一角色再打一场不产生第二个角色行', () => {
    const db = makeDb()
    importArchive(db.db, archive(), meta())
    importArchive(
      db.db,
      archive({
        bufferHash: 'hash-2',
        startedAt: '2026-12-08T20:00:00+08:00',
        dungeonName: '冷龙峰'
      }),
      meta({ contentHash: 'hash-2', sourcePath: 'G:\\...\\b.gkp.jx3dat' })
    )
    expect(count(db, 'SELECT COUNT(*) AS count FROM characters')).toBe(1)
    expect(countRaids(db.db)).toBe(2)
  })
})

describe('importArchive · 事务与失败留痕', () => {
  it('明细插入失败时整场回滚，并写一条 parse_error', () => {
    const db = makeDb()
    const bad = archive({
      loot: [loot()],
      // amount 有 CHECK (amount >= 0)，第二条必然失败
      accounts: [account(), account({ recordKey: 'a2', amount: -1 })]
    })
    const outcome = importArchive(db.db, bad, meta())
    expect(outcome.status).toBe('failed')

    expect(count(db, 'SELECT COUNT(*) AS count FROM raids')).toBe(0)
    expect(count(db, 'SELECT COUNT(*) AS count FROM raid_loot')).toBe(0)
    expect(count(db, 'SELECT COUNT(*) AS count FROM raid_accounts')).toBe(0)
    expect(
      count(db, "SELECT COUNT(*) AS count FROM import_logs WHERE status = 'parse_error'")
    ).toBe(1)
  })
})

describe('汇总口径', () => {
  it('System 收支不进 income/expense，只单列', () => {
    const db = makeDb()
    importArchive(
      db.db,
      archive({
        accounts: [
          account({ recordKey: 'a1', amount: 1200, direction: 'income' }),
          account({ recordKey: 'a2', amount: 500, direction: 'expense' }),
          account({ recordKey: 'a3', amount: 9999, direction: 'income', kind: 'system' })
        ]
      }),
      meta()
    )
    const summary = getLedgerSummary(db.db)
    expect(summary.incomeTotal).toBe(1200)
    expect(summary.expenseTotal).toBe(500)
    expect(summary.netTotal).toBe(700)
  })

  it('excluded 的场次不计入汇总，但仍出现在列表里', () => {
    const db = makeDb()
    importArchive(db.db, archive(), meta())
    db.db.prepare("UPDATE raids SET status = 'excluded'").run()

    const summary = getLedgerSummary(db.db)
    expect(summary.raidCount).toBe(0)
    expect(summary.incomeTotal).toBe(0)
    expect(listRaids(db.db)).toHaveLength(1)
  })

  it('列表把角色与心法 join 出来，时间倒序', () => {
    const db = makeDb()
    importArchive(db.db, archive(), meta())
    importArchive(
      db.db,
      archive({
        bufferHash: 'hash-2',
        startedAt: '2026-12-08T21:00:00+08:00',
        dungeonName: '冷龙峰'
      }),
      meta({ contentHash: 'hash-2', sourcePath: 'G:\\...\\b.gkp.jx3dat' })
    )
    const rows = listRaids(db.db)
    expect(rows).toHaveLength(2)
    expect(rows[0].dungeon).toBe('冷龙峰')
    expect(rows[0].character).toBe('素霏')
    expect(rows[0].server).toBe('未知')
  })
})

describe('冲突裁决', () => {
  it('明细少的一方被标 excluded', () => {
    const db = makeDb()
    const rich = archive({
      bufferHash: 'hash-a',
      loot: [loot(), loot({ recordKey: 'r2' }), loot({ recordKey: 'r3' })],
      accounts: [account()]
    })
    importArchive(db.db, rich, meta({ contentHash: 'hash-a', sourcePath: 'G:\\...\\a.gkp.jx3dat' }))

    const poor = archive({
      bufferHash: 'hash-b',
      startedAt: '2026-12-07T21:30:00+08:00',
      loot: [loot({ recordKey: 'r9' })],
      accounts: []
    })
    importArchive(db.db, poor, meta({ contentHash: 'hash-b', sourcePath: 'G:\\...\\b.gkp.jx3dat' }))

    const rows = db.db.prepare('SELECT id, status, note FROM raids ORDER BY id').all() as Array<{
      id: number
      status: string
      note: string | null
    }>
    expect(rows).toHaveLength(2)
    expect(rows[0].status).toBe('draft')
    expect(rows[1].status).toBe('excluded')
    expect(rows[1].note).toContain('疑似与场次 #1 重复')
  })

  it('新场次明细更多时，旧场次被标 excluded', () => {
    const db = makeDb()
    const poor = archive({ bufferHash: 'hash-a' })
    importArchive(db.db, poor, meta({ contentHash: 'hash-a', sourcePath: 'G:\\...\\a.gkp.jx3dat' }))

    const rich = archive({
      bufferHash: 'hash-b',
      startedAt: '2026-12-07T21:00:00+08:00',
      loot: [loot(), loot({ recordKey: 'r2' }), loot({ recordKey: 'r3' })],
      accounts: [account(), account({ recordKey: 'a2', direction: 'expense', amount: 300 })]
    })
    importArchive(db.db, rich, meta({ contentHash: 'hash-b', sourcePath: 'G:\\...\\b.gkp.jx3dat' }))

    const rows = db.db.prepare('SELECT id, status, note FROM raids ORDER BY id').all() as Array<{
      id: number
      status: string
      note: string | null
    }>
    expect(rows[0].status).toBe('excluded')
    expect(rows[0].note).toContain('疑似与场次 #2 重复')
    expect(rows[1].status).toBe('draft')
    expect(rows[1].note).toContain('已取代场次 #1')
  })

  it('时间差超过 2 小时不判冲突', () => {
    const db = makeDb()
    importArchive(db.db, archive(), meta())
    importArchive(
      db.db,
      archive({
        bufferHash: 'hash-2',
        startedAt: '2026-12-07T23:00:00+08:00',
        loot: [loot({ recordKey: 'r9' })]
      }),
      meta({ contentHash: 'hash-2', sourcePath: 'G:\\...\\b.gkp.jx3dat' })
    )
    const statuses = db.db
      .prepare('SELECT status FROM raids ORDER BY id')
      .all() as Array<{ status: string }>
    expect(statuses.every((row) => row.status === 'draft')).toBe(true)
  })
})

describe('getTodaySummary', () => {
  /** 12-09 00:00 (UTC+8) 的 UTC 表示，托盘那边就是这么算日期边界的 */
  const DAY_START = '2026-12-08T16:00:00.000Z'

  function setStartedAt(db: DatabaseHandle, id: number, startedAt: string): void {
    db.db.prepare('UPDATE raids SET started_at = ? WHERE id = ?').run(startedAt, id)
  }

  it('只算今天且未排除的场次', () => {
    const db = makeDb()
    const first = importArchive(db.db, archive(), meta())
    const second = importArchive(
      db.db,
      // 换地图避开 ±2h 冲突裁决，否则后一场会把前一场标 excluded
      archive({ bufferHash: 'hash-2', dungeonName: '冷龙峰' }),
      meta({ contentHash: 'hash-2', sourcePath: 'G:\\...\\b.gkp.jx3dat' })
    )
    expect(first.status).toBe('success')
    expect(second.status).toBe('success')

    // 一场今天（带 +08:00 偏移），一场昨天
    setStartedAt(db, (first as { raidId: number }).raidId, '2026-12-09T07:00:00+08:00')
    setStartedAt(db, (second as { raidId: number }).raidId, '2026-12-08T10:00:00+08:00')

    const summary = getTodaySummary(db.db, DAY_START)
    expect(summary.raidCount).toBe(1)
    expect(summary.netTotal).toBe(1200)
  })

  it('带 Z 的 ISO 与带 +08:00 的能落在同一个比较口径里', () => {
    const db = makeDb()
    const outcome = importArchive(db.db, archive(), meta())
    setStartedAt(db, (outcome as { raidId: number }).raidId, '2026-12-09T05:00:00.000Z')

    expect(getTodaySummary(db.db, DAY_START).raidCount).toBe(1)
  })

  it('5 人本（include_in_stats=0）不进今日汇总：与统计页同一口径', () => {
    const db = makeDb()
    const outcome = importArchive(db.db, archive(), meta())
    const raidId = (outcome as { raidId: number }).raidId
    setStartedAt(db, raidId, '2026-12-09T07:00:00+08:00')

    // 过去这里只判 status，5 人本会带着收益进托盘的「今天赚了多少」
    db.db.prepare('UPDATE raids SET include_in_stats = 0 WHERE id = ?').run(raidId)

    const summary = getTodaySummary(db.db, DAY_START)
    expect(summary.raidCount).toBe(0)
    expect(summary.netTotal).toBe(0)
  })

  it('excluded 的场次不计入，今天没有场次时返回 0', () => {
    const db = makeDb()
    const outcome = importArchive(db.db, archive(), meta())
    setStartedAt(db, (outcome as { raidId: number }).raidId, '2026-12-09T07:00:00+08:00')
    expect(getTodaySummary(db.db, DAY_START).raidCount).toBe(1)

    db.db.prepare("UPDATE raids SET status = 'excluded'").run()
    const summary = getTodaySummary(db.db, DAY_START)
    expect(summary.raidCount).toBe(0)
    expect(summary.netTotal).toBe(0)
  })
})

describe('serverFromLabel', () => {
  it('从 #区服@客户端 段里取区服', () => {
    expect(serverFromLabel('#电信区_梦江南@zhcn_hd/素霏')).toBe('电信区_梦江南')
    expect(serverFromLabel('#电信区_乾坤一掷@zhcn_hd')).toBe('电信区_乾坤一掷')
  })

  it('只有账号 UID 层时返回未知，不猜', () => {
    expect(serverFromLabel('198158383609986661@zhcn_hd/素霏')).toBe('未知')
    expect(serverFromLabel('素霏')).toBe('未知')
  })
})

describe('ensureRaidFromFile · 加密归档只建场次', () => {
  it('按文件名落出一场，带规格、难度与待补备注', () => {
    const db = makeDb()
    const outcome = ensureRaidFromFile(db.db, meta({ contentHash: 'enc-1' }), {
      dungeonName: '25人普通洛阳之战',
      startedAt: '2026-12-09T21:47:14+08:00'
    })
    expect(outcome.status).toBe('success')

    const row = db.db.prepare('SELECT * FROM raids').get() as Record<string, unknown>
    expect(row.dungeon_name).toBe('25人普通洛阳之战')
    expect(row.difficulty).toBe('普通')
    expect(row.started_at).toBe('2026-12-09T21:47:14+08:00')
    expect(row.include_in_stats).toBe(1)
    expect(row.status).toBe('draft')
    expect(row.player_count).toBe(0)
    expect(String(row.note)).toContain('明细待补')
    expect(Number(row.expense_total)).toBe(0)
  })

  it('同一份字节再调一次不会建第二场', () => {
    const db = makeDb()
    const seed = { dungeonName: '25人英雄洛阳之战', startedAt: '2026-12-09T20:15:51+08:00' }
    const first = ensureRaidFromFile(db.db, meta({ contentHash: 'enc-2' }), seed)
    const second = ensureRaidFromFile(db.db, meta({ contentHash: 'enc-2' }), seed)
    expect(first.status).toBe('success')
    expect(second.status).toBe('duplicate')
    expect(countRaids(db.db)).toBe(1)
  })

  it('同一场里离开又进来的第二个文件并进已有场次，不新增行', () => {
    const db = makeDb()
    const first = ensureRaidFromFile(db.db, meta({ contentHash: 'seg-1' }), {
      dungeonName: '25人普通洛阳之战',
      startedAt: '2026-12-09T21:47:14+08:00'
    })
    const second = ensureRaidFromFile(
      db.db,
      meta({
        contentHash: 'seg-2',
        sourcePath: 'G:\\x\\2026-12-09-21-54-22_25人普通洛阳之战.gkp.jx3dat'
      }),
      { dungeonName: '25人普通洛阳之战', startedAt: '2026-12-09T21:54:22+08:00' }
    )
    expect(second.status).toBe('duplicate')
    if (second.status !== 'duplicate' || first.status !== 'success') return
    expect(second.reason).toBe('merged')
    expect(second.raidId).toBe(first.raidId)
    expect(countRaids(db.db)).toBe(1)
  })

  it('同名但难度不同、隔了近一小时，不合并', () => {
    const db = makeDb()
    ensureRaidFromFile(db.db, meta({ contentHash: 'd-1' }), {
      dungeonName: '25人英雄洛阳之战',
      startedAt: '2026-12-09T20:28:17+08:00'
    })
    ensureRaidFromFile(db.db, meta({ contentHash: 'd-2' }), {
      dungeonName: '25人普通洛阳之战',
      startedAt: '2026-12-09T21:47:14+08:00'
    })
    expect(countRaids(db.db)).toBe(2)
  })

  it('5 人本照样建，但不计入统计，两条备注都在', () => {
    const db = makeDb()
    ensureRaidFromFile(db.db, meta({ contentHash: 'enc-3' }), { dungeonName: '无量宫' })
    const row = db.db.prepare('SELECT * FROM raids').get() as Record<string, unknown>
    expect(row.include_in_stats).toBe(0)
    expect(row.status).toBe('excluded')
    expect(String(row.note)).toContain('明细待补')
    expect(String(row.note)).toContain('5 人本')
  })
})
