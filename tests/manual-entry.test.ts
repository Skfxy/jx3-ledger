import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { createManualRaid } from '@main/services/ledger-store'
import { queryRaids } from '@main/services/ledger-query'
import { composeManualStartedAt } from '@shared/manual-raid'
import type { ManualRaidInput } from '@shared/types'

/**
 * 人工记一笔（E02-S5）。
 *
 * 这功能直接往用户账本里写数，所以用例盯两件事：
 * 拦得住不该存的（两个 0、负数、空角色），以及对得上的（总额、来源、角色不重复建）。
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-manual-entry-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

function input(patch: Partial<ManualRaidInput> = {}): ManualRaidInput {
  return {
    characterName: '素霏',
    server: '梦江南',
    school: '',
    dungeonName: '25人普通洛阳之战',
    startedAt: composeManualStartedAt('2026-12-09', '21:47') ?? '',
    income: 2000,
    expense: 0,
    note: '',
    ...patch
  }
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 上句柄偶发未释放，不影响断言
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 句柄没释放时删不掉，留在临时目录里也无妨
    }
  }
})

describe('createManualRaid', () => {
  it('已有角色补一笔：落成手动场次，金额与净额对得上', () => {
    const { db } = makeDb()
    const result = createManualRaid(db, input())
    expect(result.ok).toBe(true)

    const row = db.prepare('SELECT * FROM raids').get() as Record<string, unknown>
    expect(row.source).toBe('manual')
    expect(row.status).toBe('confirmed')
    expect(row.include_in_stats).toBe(1)
    expect(row.income_total).toBe(2000)
    expect(row.expense_total).toBe(0)
    expect(row.net_total).toBe(2000)
    expect(row.totals_locked).toBe(1)
    expect(row.content_hash).toBeNull()
  })

  it('新角色名先建档案，再补一笔不会重复建', () => {
    const { db } = makeDb()
    createManualRaid(db, input({ characterName: '柳风骨' }))
    createManualRaid(db, input({ characterName: '柳风骨' }))

    const characters = db.prepare('SELECT name, server, role_dir FROM characters').all() as Array<
      Record<string, unknown>
    >
    expect(characters).toHaveLength(1)
    expect(characters[0].name).toBe('柳风骨')
    expect(characters[0].role_dir).toBeNull()
    expect(db.prepare('SELECT COUNT(*) AS n FROM raids').get()).toEqual({ n: 2 })
  })

  it('人工记账不会抹掉已有角色绑定的目录', () => {
    const { db } = makeDb()
    db.prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES ('素霏', '梦江南', '北傲诀', 1, '198158383609986661@zhcn_hd', '2026-12-01', '2026-12-01')`
    ).run()

    createManualRaid(db, input())

    const row = db
      .prepare('SELECT role_dir, school, school_confirmed FROM characters')
      .get() as Record<string, unknown>
    expect(row.role_dir).toBe('198158383609986661@zhcn_hd')
    expect(row.school).toBe('北傲诀')
    expect(row.school_confirmed).toBe(1)
  })

  it('收入和支出都为 0 时拒绝保存，库里不留行', () => {
    const { db } = makeDb()
    const result = createManualRaid(db, input({ income: 0, expense: 0 }))
    expect(result).toEqual({ ok: false, reason: '收入和支出至少填一项' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM raids').get()).toEqual({ n: 0 })
  })

  it('负数金额被拦下', () => {
    const { db } = makeDb()
    expect(createManualRaid(db, input({ income: -100 })).ok).toBe(false)
    expect(createManualRaid(db, input({ expense: -1 })).ok).toBe(false)
    // 渲染层传来的非数字在 IPC 层变成 NaN，服务层同样要拦
    expect(createManualRaid(db, input({ income: Number.NaN })).ok).toBe(false)
    expect(db.prepare('SELECT COUNT(*) AS n FROM raids').get()).toEqual({ n: 0 })
  })

  it('角色名或副本名为空时拒绝保存', () => {
    const { db } = makeDb()
    expect(createManualRaid(db, input({ characterName: '   ' })).ok).toBe(false)
    expect(createManualRaid(db, input({ dungeonName: '' })).ok).toBe(false)
  })

  it('5 人本照收，但标成不计入统计', () => {
    const { db } = makeDb()
    const result = createManualRaid(db, input({ dungeonName: '5人英雄无量宫', income: 500 }))
    expect(result.ok).toBe(true)

    const row = db.prepare('SELECT * FROM raids').get() as Record<string, unknown>
    expect(row.include_in_stats).toBe(0)
    expect(row.status).toBe('excluded')
    expect(String(row.note)).toContain('5 人本')
  })

  it('补录的场次能被「手动记账」筛选命中', () => {
    const { db } = makeDb()
    createManualRaid(db, input())
    const page = queryRaids(db, { source: 'manual' })
    expect(page.total).toBe(1)
    expect(page.rows[0].source).toBe('manual')
    expect(page.aggregates.netTotal).toBe(2000)
  })
})

describe('composeManualStartedAt', () => {
  it('时间留空按当天 00:00', () => {
    const iso = composeManualStartedAt('2026-12-09', '')
    expect(iso).not.toBeNull()
    const local = new Date(iso as string)
    expect(local.getFullYear()).toBe(2026)
    expect(local.getMonth()).toBe(11)
    expect(local.getDate()).toBe(9)
    expect(local.getHours()).toBe(0)
    expect(local.getMinutes()).toBe(0)
  })

  it('填了时间就按填的来', () => {
    const iso = composeManualStartedAt('2026-12-09', '21:47')
    expect(iso).not.toBeNull()
    const local = new Date(iso as string)
    expect(local.getHours()).toBe(21)
    expect(local.getMinutes()).toBe(47)
  })

  it('日期为空或不合法时返回 null', () => {
    expect(composeManualStartedAt('', '21:47')).toBeNull()
    expect(composeManualStartedAt('不是日期', '')).toBeNull()
  })
})
