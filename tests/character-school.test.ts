import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import {
  inferSchoolFor,
  listUnconfirmedCharacters,
  setCharacterSchool
} from '@main/services/character-school'
import { queryCharacters } from '@main/services/ledger-query'
import { createManualRaid } from '@main/services/ledger-store'
import { composeManualStartedAt } from '@shared/manual-raid'
import { XINFA_LIST, isKnownXinfa, schoolOfXinfaName } from '@shared/xinfa'

/**
 * 角色心法确认（E02-S6）。
 *
 * 这组用例守两条底线：
 *   1. 心法只有一个权威来源 `characters.school`——改一次，历史场次跟着变（不需要回填）
 *   2. 没证据就不写：推断两路数据源未通时必须返回 null，不许猜一个填进权威列
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-character-school-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

function seedCharacter(
  db: DatabaseHandle['db'],
  school = '',
  confirmed = 0,
  name = '素霏'
): number {
  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, '梦江南', ?, ?, '198158383609986661@zhcn_hd', '2026-12-01', '2026-12-01')`
    )
    .run(name, school, confirmed)
  return Number(info.lastInsertRowid)
}

/** 造一场该角色的真实场次，用来验证"改心法→历史同步" */
function seedRaid(db: DatabaseHandle['db'], characterId: number): void {
  createManualRaid(db, {
    characterName: '素霏',
    server: '梦江南',
    school: '',
    dungeonName: '25人英雄冷龙峰',
    startedAt: composeManualStartedAt('2026-12-09', '21:47') ?? '',
    income: 2000,
    expense: 500,
    note: '',
    ...{ characterId }
  })
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 句柄偶发未释放，不影响断言
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 删不掉就留着
    }
  }
})

describe('shared 心法表', () => {
  it('30 个心法都在表内，表外名字查不到门派', () => {
    expect(XINFA_LIST).toHaveLength(30)
    expect(isKnownXinfa('北傲诀')).toBe(true)
    expect(isKnownXinfa('北傲决')).toBe(false)
    expect(schoolOfXinfaName('北傲诀')).toBe('霸刀')
    expect(schoolOfXinfaName('不存在的门派')).toBe('')
  })
})

describe('listUnconfirmedCharacters', () => {
  it('只返回 school_confirmed = 0 的角色，有值但没确认也算', () => {
    const { db } = makeDb()
    const blank = seedCharacter(db, '', 0, '素霏')
    const valued = seedCharacter(db, '北傲诀', 0, '柳风骨')
    seedCharacter(db, '山居剑意', 1, '燕小楼')

    const pending = listUnconfirmedCharacters(db)
    expect(pending.map((item) => item.id).sort()).toEqual([blank, valued].sort())
  })
})

describe('setCharacterSchool', () => {
  it('写入心法同时置为已确认，该角色不再出现在待确认里', () => {
    const { db } = makeDb()
    const id = seedCharacter(db)

    expect(setCharacterSchool(db, { characterId: id, school: '北傲诀' })).toEqual({ ok: true })

    const row = db.prepare('SELECT school, school_confirmed FROM characters').get() as {
      school: string
      school_confirmed: number
    }
    expect(row.school).toBe('北傲诀')
    expect(row.school_confirmed).toBe(1)
    expect(listUnconfirmedCharacters(db)).toHaveLength(0)
  })

  it('表外心法拒绝写入，原值不动', () => {
    const { db } = makeDb()
    const id = seedCharacter(db, '北傲诀', 1)

    const result = setCharacterSchool(db, { characterId: id, school: '随便写的' })
    expect(result).toEqual({ ok: false, reason: 'unknown-school' })

    const row = db.prepare('SELECT school, school_confirmed FROM characters').get() as {
      school: string
      school_confirmed: number
    }
    expect(row.school).toBe('北傲诀')
    expect(row.school_confirmed).toBe(1)
  })

  it('角色不存在时返回 not-found，不抛', () => {
    const { db } = makeDb()
    expect(setCharacterSchool(db, { characterId: 999, school: '北傲诀' })).toEqual({
      ok: false,
      reason: 'not-found'
    })
  })

  it('改心法后，该角色历史场次的心法与门派同步变化（无需回填）', () => {
    const { db } = makeDb()
    const id = seedCharacter(db, '北傲诀', 1)
    seedRaid(db, id)

    const before = queryCharacters(db).find((row) => row.id === id)
    expect(before?.school).toBe('北傲诀')

    setCharacterSchool(db, { characterId: id, school: '孤锋诀' })

    const after = queryCharacters(db).find((row) => row.id === id)
    expect(after?.school).toBe('孤锋诀')
    expect(after?.raidCount).toBe(1)
    // 场次的钱不受影响：心法只换标签，不碰金额
    expect(after?.netTotal).toBe(1500)
  })
})

describe('inferSchoolFor', () => {
  it('两路数据源未通时不猜：返回 null 而不是某个门派', () => {
    const { db } = makeDb()
    const id = seedCharacter(db)
    expect(inferSchoolFor(db, id)).toEqual({ school: null, source: null })
  })

  it('角色不存在时也不抛', () => {
    const { db } = makeDb()
    expect(inferSchoolFor(db, 404)).toEqual({ school: null, source: null })
  })
})
