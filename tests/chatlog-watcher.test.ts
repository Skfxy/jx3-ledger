import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { ChatlogWatcher, collectSettlements, settlementKey } from '@main/services/chatlog-watcher'
import type { ChatSignal } from '@main/services/chatlog-watcher'

const SCHEMA = `
  CREATE TABLE ChatInfo(key NVARCHAR(128) PRIMARY KEY, value NVARCHAR(4096));
  CREATE TABLE ChatLog(
    hash INTEGER, type VARCHAR(64), time INTEGER,
    talker NVARCHAR(20), text NVARCHAR(400), msg NVARCHAR(4000),
    PRIMARY KEY(time, hash)
  );
`

const roots: string[] = []

interface Seed {
  hash: number
  type: string
  time: number
  text: string
}

function makeDataDir(): { dataDir: string; file: string } {
  const dataDir = mkdtempSync(join(tmpdir(), 'jx3-watch-'))
  roots.push(dataDir)
  const dir = join(dataDir, '432345564259376294@zhcn_hd', 'userdata', 'chat_log')
  const file = join(dir, 'chatlog_beb1fc.v2.db')
  mkdirSync(dir, { recursive: true })
  const db = new Database(file)
  db.exec(SCHEMA)
  db.close()
  return { dataDir, file }
}

function append(file: string, rows: Seed[]): void {
  const db = new Database(file)
  const insert = db.prepare(
    'INSERT INTO ChatLog(hash, type, time, talker, text, msg) VALUES (?, ?, ?, ?, ?, ?)'
  )
  for (const row of rows) insert.run(row.hash, row.type, row.time, '', row.text, row.text)
  db.close()
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('ChatlogWatcher', () => {
  it('首轮把结算、成交、到账都识别出来', () => {
    const { dataDir, file } = makeDataDir()
    const now = Math.floor(Date.now() / 1000) - 60
    append(file, [
      {
        hash: 1,
        type: 'MSG_ROOM',
        time: now,
        text: '[房间][很硬的盾·幽月轮]：[夕迟指环]开始拍卖'
      },
      {
        hash: 2,
        type: 'MSG_ROOM',
        time: now + 5,
        text: '[房间][区长·剑胆琴心]：[区长·剑胆琴心]花费[2000金]购买了[朴磐囊]'
      },
      {
        hash: 3,
        type: 'MSG_MONEY',
        time: now + 10,
        text: '你获得：2772000。'
      },
      {
        hash: 4,
        type: 'MSG_ROOM',
        time: now + 20,
        text: '[房间][很硬的盾·幽月轮]：拍团目前总收入为：705500金，补贴总费用：12500金， 实际可用分配金额：693000金， 分配人数：25， 每人底薪：27720金。'
      }
    ])

    const signals: ChatSignal[] = []
    const watcher = new ChatlogWatcher({ onSignal: (signal) => signals.push(signal), pollMs: 999999 })
    try {
      watcher.start(dataDir)
      expect(signals.map((signal) => signal.kind)).toEqual([
        'auction-start',
        'trade',
        'money-gain',
        'settlement'
      ])
      expect(signals[0].characterKey).toBe('432345564259376294@zhcn_hd')

      const settled = signals[3]
      if (settled.kind !== 'settlement') throw new Error('第三条应当是结算')
      expect(settled.settlement.baseGold).toBe(27720)

      // 第二轮没有新行，不应重复发信号
      watcher.pollOnce()
      expect(signals).toHaveLength(4)
    } finally {
      watcher.stop()
    }
  })

  it('新增的行只报一次（游标可靠）', () => {
    const { dataDir, file } = makeDataDir()
    const now = Math.floor(Date.now() / 1000) - 60
    append(file, [{ hash: 1, type: 'MSG_SYS', time: now, text: '无关消息' }])

    const signals: ChatSignal[] = []
    const watcher = new ChatlogWatcher({ onSignal: (signal) => signals.push(signal), pollMs: 999999 })
    try {
      watcher.start(dataDir)
      expect(signals).toHaveLength(0)

      append(file, [
        {
          hash: 2,
          type: 'MSG_ROOM',
          time: now + 30,
          text: '[房间][罗大憾·梦江南]：拍团目前总收入为：150700金，补贴总费用：0金， 实际可用分配金额：150700金， 分配人数：21， 每人底薪：7176金。'
        }
      ])
      watcher.pollOnce()
      expect(signals.filter((signal) => signal.kind === 'settlement')).toHaveLength(1)

      // 再来一轮：游标已经推到最新，不会重复报
      watcher.pollOnce()
      expect(signals.filter((signal) => signal.kind === 'settlement')).toHaveLength(1)
    } finally {
      watcher.stop()
    }
  })

  it('回看窗口外的历史不重复补', () => {
    const { dataDir, file } = makeDataDir()
    const longAgo = Math.floor(Date.now() / 1000) - 30 * 24 * 3600
    append(file, [
      {
        hash: 1,
        type: 'MSG_ROOM',
        time: longAgo,
        text: '[房间][某人·梦江南]：拍团目前总收入为：100金，补贴总费用：0金， 实际可用分配金额：100金， 分配人数：25， 每人底薪：4金。'
      }
    ])
    const signals: ChatSignal[] = []
    const watcher = new ChatlogWatcher({ onSignal: (signal) => signals.push(signal), pollMs: 999999 })
    try {
      watcher.start(dataDir)
      expect(signals).toHaveLength(0)
    } finally {
      watcher.stop()
    }
  })
})

describe('settlementKey / collectSettlements', () => {
  it('同场两队记录（五分钟内同数值）判为同一条', () => {
    const settlement = {
      totalGold: 705500,
      subsidyGold: 12500,
      payableGold: 693000,
      headCount: 25,
      baseGold: 27720
    }
    expect(settlementKey(settlement, 1000)).toBe(settlementKey(settlement, 1100))
    expect(settlementKey(settlement, 1000)).not.toBe(settlementKey(settlement, 1000 + 400))
  })

  it('collectSettlements 能把历史场次一次读出来', () => {
    const { file } = makeDataDir()
    append(file, [
      {
        hash: 1,
        type: 'MSG_ROOM',
        time: 100,
        text: '[房间][甲·梦江南]：拍团目前总收入为：100金，补贴总费用：0金， 实际可用分配金额：100金， 分配人数：25， 每人底薪：4金。'
      },
      {
        hash: 2,
        type: 'MSG_ROOM',
        time: 200,
        text: '[房间][乙·梦江南]：拍团目前总收入为：200金，补贴总费用：0金， 实际可用分配金额：200金， 分配人数：10， 每人底薪：20金。'
      }
    ])
    const settlements = collectSettlements(file)
    expect(settlements.map((item) => item.settlement.totalGold)).toEqual([100, 200])
  })
})

