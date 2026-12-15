import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { ChatlogLedger } from '@main/services/chatlog-ledger'
import type { ChatlogCharacter } from '@main/services/chatlog-ledger'
import { ChatlogWatcher } from '@main/services/chatlog-watcher'
import type { ChatSignal } from '@main/services/chatlog-watcher'

/**
 * 真机聊天库回放：把 2026-11-25 ~ 12-14 的原始 `chatlog_beb1fc.v2.db` 整库喂一遍监听器，
 * 断言它自己算出来的账与人工核对的结果一致。
 *
 * 库不在（比如换了机器）就跳过，不当作失败；这也方便 `npm run seed:chatlog`
 * 用 `JX3_SEED_DB` 把结果直接写进 app 的真实账本库。
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const CHAT_DB =
  process.env.JX3_CHAT_DB ?? 'C:/Users/xnyf/Desktop/测试数据/chatlog_beb1fc.v2(1).db'
const SEED_DB = process.env.JX3_SEED_DB

const CHARACTER_KEY = '432345564259376294@zhcn_hd'

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 句柄偶尔释放慢
    }
  }
  if (!SEED_DB) {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  }
})

/** 把一个聊天库摆成监听器认识的目录结构，然后整库跑一遍 */
function replayInto(handle: DatabaseHandle): { raids: Record<string, unknown>[] } {
  const character: ChatlogCharacter = { name: '叶无念', server: '梦江南' }
  const ledger = new ChatlogLedger({
    getDb: () => handle.db,
    resolveCharacter: () => character
  })

  const root = mkdtempSync(join(tmpdir(), 'jx3-replay-'))
  tempDirs.push(root)
  const chatDir = join(root, CHARACTER_KEY, 'userdata', 'chat_log')
  mkdirSync(chatDir, { recursive: true })
  copyFileSync(CHAT_DB, join(chatDir, 'chatlog_beb1fc.v2.db'))

  const watcher = new ChatlogWatcher({
    pageSize: 5000,
    // 整个库都在回看范围内
    backfillMs: 400 * 24 * 3600 * 1000,
    onSignal: (signal: ChatSignal) => {
      ledger.handle(signal)
    }
  })
  watcher.start(root)
  watcher.stop()

  const raids = handle.db
    .prepare(
      `SELECT r.*, c.name AS character_name FROM raids r
         JOIN characters c ON c.id = r.character_id
        ORDER BY r.ended_at`
    )
    .all() as Record<string, unknown>[]
  return { raids }
}

const available = existsSync(CHAT_DB)

describe.skipIf(!available)('真机库回放：整库重算', () => {
  it('只认得到钱的那几场，金额与人工核对一致', () => {
    const handle = SEED_DB
      ? connectDatabase(SEED_DB, MIGRATIONS_DIR)
      : connectDatabase(join(mkdtempSync(join(tmpdir(), 'jx3-replay-db-')), 'ledger.db'), MIGRATIONS_DIR)
    handles.push(handle)
    if (!SEED_DB) tempDirs.push(join(handle.db.name, '..'))

    const { raids } = replayInto(handle)

    // 五场都有「钱到账」：11-30 是旧库的底薪广播给出的预告，到账隔了 4 分半；
    // 12-03/12-06 那些散碎的到账与拍卖无关，不进账。
    expect(raids.map((raid) => raid.ended_at)).toEqual([
      '2026-11-30 22:33:01',
      '2026-12-02 21:17:02',
      '2026-12-08 22:38:55',
      '2026-12-09 22:35:30',
      '2026-12-14 22:54:14'
    ])

    const byDate = new Map(raids.map((raid) => [String(raid.ended_at).slice(0, 10), raid]))

    expect(byDate.get('2026-11-30')).toMatchObject({
      income_total: 52624,
      expense_total: 2000,
      dungeon_name: '英雄洛阳之战',
      character_name: '叶无念'
    })
    expect(byDate.get('2026-12-02')).toMatchObject({
      income_total: 6412,
      expense_total: 1100,
      net_total: 5312
    })
    expect(byDate.get('2026-12-08')).toMatchObject({ income_total: 23872 })
    expect(byDate.get('2026-12-09')).toMatchObject({ income_total: 7176, expense_total: 1000 })
    expect(byDate.get('2026-12-14')).toMatchObject({
      income_total: 16888,
      expense_total: 13100,
      net_total: 3788,
      dungeon_name: '英雄洛阳之战'
    })

    // 人数与「不计入统计」两个旧字段彻底不写了
    for (const raid of raids) {
      expect(raid.player_count).toBeNull()
      expect(raid.note).toBeNull()
      expect(raid.include_in_stats).toBe(1)
      expect(raid.source).toBe('auto')
    }
  })

  it('支出只来自本角色的「你花费」，别人拍的不进账', () => {
    const handle = SEED_DB
      ? connectDatabase(SEED_DB, MIGRATIONS_DIR)
      : connectDatabase(join(mkdtempSync(join(tmpdir(), 'jx3-replay-db-')), 'ledger.db'), MIGRATIONS_DIR)
    handles.push(handle)
    if (!SEED_DB) tempDirs.push(join(handle.db.name, '..'))

    replayInto(handle)

    const expenses = handle.db
      .prepare("SELECT character_name, amount FROM raid_accounts WHERE direction = 'expense' ORDER BY amount")
      .all() as Array<{ character_name: string; amount: number }>
    expect(expenses.map((row) => row.amount)).toEqual([100, 100, 1000, 1000, 2000, 3000, 10000])
    expect(new Set(expenses.map((row) => row.character_name))).toEqual(new Set(['叶无念']))
    expect(expenses.reduce((sum, row) => sum + row.amount, 0)).toBe(17200)
  })
})