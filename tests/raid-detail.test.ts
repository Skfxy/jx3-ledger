import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { describeDungeon } from '@main/services/chatlog-parse'
import { ChatlogLedger } from '@main/services/chatlog-ledger'
import { queryRaidDetail } from '@main/services/raid-detail'
import type { ChatSignal } from '@main/services/chatlog-watcher'

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const KEY = '432345564259376294@zhcn_hd'
const FILE = 'C:/fake/chatlog_beb1fc.v2.db'

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-raid-detail-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

function makeLedger(handle: DatabaseHandle): ChatlogLedger {
  return new ChatlogLedger({
    getDb: () => handle.db,
    resolveCharacter: () => ({ name: '叶无念', server: '梦江南' })
  })
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 句柄释放慢，忽略
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const T_START = 1797256028
const T_SETTLE = 1797260024
const T_GAIN = 1797260054

describe('场次详情与来源追溯', () => {
  it('结算后详情页能拿到标题、三指标、收支与聊天来源原文', () => {
    const handle = makeDb()
    const ledger = makeLedger(handle)
    const base = { characterKey: KEY, file: FILE }

    const signals: ChatSignal[] = [
      { ...base, kind: 'raid-start', time: T_START, text: '目前队伍分配模式为：拍团分配。' },
      {
        ...base,
        kind: 'raid-name',
        time: T_START + 60,
        dungeon: describeDungeon('25人英雄洛阳之战'),
        text: '你的秘境宝藏背靠[25人英雄洛阳之战]。'
      },
      {
        ...base,
        kind: 'self-purchase',
        time: T_START + 3793,
        purchase: { item: '凌峦囊', gold: 3000, rawCost: '3000金' },
        text: '你花费[3000金]购买了[凌峦囊]。'
      },
      { ...base, kind: 'settle-request', time: T_SETTLE, text: '你发起收入分配。' },
      { ...base, kind: 'money-gain', time: T_GAIN, cents: 1688800, text: '你获得：1688800。' },
      // 收口后的尾巴支出：既进明细，也进来源
      {
        ...base,
        kind: 'self-purchase',
        time: T_GAIN + 5,
        purchase: { item: '河清砂·暗器（破防）', gold: 100, rawCost: '100金' },
        text: '你花费[100金]购买了[河清砂·暗器（破防）]。'
      }
    ]
    for (const signal of signals) ledger.handle(signal)

    const raidId = (handle.db.prepare('SELECT id FROM raids').get() as { id: number }).id
    const detail = queryRaidDetail(handle.db, raidId)
    expect(detail).not.toBeNull()
    if (!detail) throw new Error('detail 不应为空')

    expect(detail.character).toBe('叶无念')
    expect(detail.dungeon).toBe('25人英雄洛阳之战')
    expect(detail.income).toBe(16888)
    expect(detail.expense).toBe(3100)
    expect(detail.net).toBe(13788)
    expect(detail.source).toBe('auto')
    expect(detail.includeInStats).toBe(true)

    expect(detail.accounts.map((row) => [row.direction, row.kind, row.amount])).toEqual([
      ['expense', 'trade', 3000],
      ['income', 'salary', 16888],
      ['expense', 'trade', 100]
    ])

    expect(detail.sources.map((row) => row.kind)).toEqual([
      'dungeon',
      'purchase',
      'settle',
      'income',
      'purchase'
    ])
    expect(detail.sources.find((row) => row.kind === 'income')?.text).toBe('你获得：1688800。')
    expect(detail.sources.filter((row) => row.kind === 'purchase').map((row) => row.text)).toEqual([
      '你花费[3000金]购买了[凌峦囊]。',
      '你花费[100金]购买了[河清砂·暗器（破防）]。'
    ])
  })

  it('同一场被重算时来源行整组重写，不会叠加两份', () => {
    const handle = makeDb()
    const base = { characterKey: KEY, file: FILE }
    const first = makeLedger(handle)
    first.handle({ ...base, kind: 'raid-start', time: T_START })
    first.handle({ ...base, kind: 'settle-request', time: T_SETTLE, text: '结算提示' })
    first.handle({ ...base, kind: 'money-gain', time: T_GAIN, cents: 1688800, text: '你获得：1688800。' })

    // 另一个聊天库把同一场再读一遍（时间差几秒、原文带句号）：复用已有场次，来源整组重写
    const second = makeLedger(handle)
    second.handle({ ...base, kind: 'settle-request', time: T_SETTLE + 5, text: '结算提示 2' })
    second.handle({ ...base, kind: 'money-gain', time: T_GAIN + 8, cents: 1688800, text: '你获得：1688800。' })

    const raidIds = handle.db.prepare('SELECT id FROM raids').all() as Array<{ id: number }>
    expect(raidIds).toHaveLength(1)
    const detail = queryRaidDetail(handle.db, raidIds[0].id)
    if (!detail) throw new Error('detail 不应为空')
    expect(detail.sources.map((row) => row.text)).toEqual(['结算提示 2', '你获得：1688800。'])
  })

  it('不存在的场次返回 null', () => {
    const handle = makeDb()
    expect(queryRaidDetail(handle.db, 99999)).toBeNull()
  })
})