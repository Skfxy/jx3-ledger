import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import iconv from 'iconv-lite'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import {
  JCL_HEAD_BYTES,
  inferXinfaFromForce,
  readXinfaFromCombatLog,
  xinfaFromJclText
} from '@main/services/character-school-infer'
import {
  startSchoolSync,
  syncCurrentRoleCharacter,
  syncSchoolsFromPresence
} from '@main/services/character-school-sync'
import { FORCE_SCHOOL, XINFA_LIST, schoolOfForce, xinfaCandidatesByForce } from '@shared/xinfa'

/**
 * 角色心法自动识别（E02-S11）。
 *
 * 覆盖计划里的 I/O 矩阵六条：
 * FORCE_SINGLE / FORCE_DUAL_JCL / DUAL_NO_JCL / UNKNOWN_FORCE / CONFIRMED_KEEP / JCL_TRUNCATED
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []
const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) {
    try {
      close()
    } catch {
      // 已关闭就跳过
    }
  }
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

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-school-infer-db-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-school-infer-data-'))
  tempDirs.push(dir)
  return dir
}

function seedCharacter(
  db: DatabaseHandle['db'],
  opts: { name: string; server?: string; guid: string; school?: string | null; confirmed?: number }
): number {
  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '2026-12-01', '2026-12-01')`
    )
    .run(
      opts.name,
      opts.server ?? '梦江南',
      opts.school ?? null,
      opts.confirmed ?? 0,
      `${opts.guid}@zhcn_hd`
    )
  return Number(info.lastInsertRowid)
}

interface PresenceSeed {
  guid: string
  name: string
  server?: string
  force: number
  time?: number
}

/** 造一份账号级角色统计库 `dungeon_stat.v3.db`（列与真机一致） */
function writePresenceDb(dataDir: string, rows: PresenceSeed[]): string {
  const dir = join(dataDir, '!all-users@zhcn_hd', 'userdata', 'role_statistics')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'dungeon_stat.v3.db')
  const db = new Database(file)
  db.exec(`CREATE TABLE IF NOT EXISTS DungeonInfo (
    guid TEXT, account TEXT, region TEXT, server TEXT, name TEXT, force INTEGER,
    level INTEGER, equip_score INTEGER, copy_info TEXT, progress_info TEXT, time INTEGER, extra TEXT
  )`)
  const insert = db.prepare(
    `INSERT INTO DungeonInfo (guid, account, region, server, name, force, level, equip_score,
                              copy_info, progress_info, time, extra)
     VALUES (?, 'acc', 'zhcn_hd', ?, ?, ?, 130, 20000, '{}', '{}', ?, '{}')`
  )
  for (const row of rows) {
    insert.run(row.guid, row.server ?? '梦江南', row.name, row.force, row.time ?? 1797346675)
  }
  db.close()
  return file
}

/** 造一份角色自己的战斗日志 `.jcl`（GBK），行格式与真机一致 */
function writeJcl(dataDir: string, guid: string, lines: string[], fileName: string): string {
  const dir = join(dataDir, `${guid}@zhcn_hd`, 'userdata', 'combat_logs')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, fileName)
  writeFileSync(file, iconv.encode(lines.join('\n'), 'gbk'))
  return file
}

function jclEntityLine(guid: string, name: string, force: number, xinfaId: number): string {
  return `2320281390\t2275386\t1797346676\t11850041\t4\t{536986238,"${name}",${force},${xinfaId},22549,[8]="${guid}"}`
}

describe('shared force → 门派/心法表', () => {
  it('真机对出来的编号齐全，心法表 33 条', () => {
    expect(XINFA_LIST).toHaveLength(33)
    expect(Object.keys(FORCE_SCHOOL)).toHaveLength(21)
    expect(schoolOfForce(23)).toBe('霸刀')
    expect(schoolOfForce(10)).toBe('明教')
    expect(schoolOfForce(0)).toBe('无相楼')
    expect(schoolOfForce(215)).toBe('段氏')
    expect(schoolOfForce(999)).toBeNull()
    expect(xinfaCandidatesByForce(23)).toEqual(['北傲诀'])
    expect(xinfaCandidatesByForce(10).sort()).toEqual(['明尊琉璃体', '焚影圣诀'])
    expect(xinfaCandidatesByForce(0)).toEqual(['幽罗引'])
    expect(xinfaCandidatesByForce(999)).toEqual([])
  })
})

describe('inferXinfaFromForce', () => {
  it('单心法门派直接定，双心法门派与未知编号返回 null', () => {
    expect(inferXinfaFromForce(23)).toBe('北傲诀')
    expect(inferXinfaFromForce(0)).toBe('幽罗引')
    expect(inferXinfaFromForce(215)).toBe('周天功')
    expect(inferXinfaFromForce(10)).toBeNull()
    expect(inferXinfaFromForce(999)).toBeNull()
  })
})

describe('xinfaFromJclText / readXinfaFromCombatLog', () => {
  it('从实体行的心法 ID 定出双心法门派的心法（FORCE_DUAL_JCL）', () => {
    const guid = '432345564260373491'
    const text = [
      '1831423682\t2275370\t1797346675\t11849030\t13\t{536986265,true}',
      jclEntityLine(guid, '陆瑾叶·梦江南', 10, 10242)
    ].join('\n')
    expect(xinfaFromJclText(text, guid)).toBe('焚影圣诀')

    const dataDir = makeDataDir()
    writeJcl(dataDir, guid, [text], '2026-12-15-22-57-56-25人普通洛阳之战.jcl')
    expect(readXinfaFromCombatLog(dataDir, guid)).toBe('焚影圣诀')
  })

  it('没有战斗日志时返回 null（DUAL_NO_JCL）', () => {
    const dataDir = makeDataDir()
    expect(readXinfaFromCombatLog(dataDir, '432345564260373491')).toBeNull()
  })

  it('自己那行在头部 256KB 之外时读不到，返回 null（JCL_TRUNCATED）', () => {
    const guid = '432345564260373491'
    const filler = '1\t2\t3\t4\t1\t{0}\n'.repeat(Math.ceil(JCL_HEAD_BYTES / 10) + 50)
    const text = filler + jclEntityLine(guid, '陆瑾叶·梦江南', 10, 10242) + '\n'
    expect(xinfaFromJclText(text.slice(0, JCL_HEAD_BYTES / 2), guid)).toBeNull()

    const dataDir = makeDataDir()
    writeJcl(dataDir, guid, [text], '2026-12-15-22-57-56-truncated.jcl')
    expect(readXinfaFromCombatLog(dataDir, guid)).toBeNull()
  })
})

describe('syncSchoolsFromPresence', () => {
  it('单心法门派：force 23 → 北傲诀，school_confirmed 保持 0（FORCE_SINGLE）', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    const id = seedCharacter(db, { name: '叶无念', guid: '432345564259376294' })
    writePresenceDb(dataDir, [{ guid: '432345564259376294', name: '叶无念·梦江南', force: 23 }])

    expect(syncSchoolsFromPresence(db, dataDir)).toBe(1)
    const row = db.prepare('SELECT school, school_confirmed FROM characters WHERE id = ?').get(id) as {
      school: string
      school_confirmed: number
    }
    expect(row).toEqual({ school: '北傲诀', school_confirmed: 0 })
  })

  it('双心法门派 + 战斗日志 → 精确心法（FORCE_DUAL_JCL）', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    const guid = '432345564260373491'
    seedCharacter(db, { name: '陆瑾叶', guid })
    writePresenceDb(dataDir, [{ guid, name: '陆瑾叶·梦江南', force: 10 }])
    writeJcl(dataDir, guid, [jclEntityLine(guid, '陆瑾叶·梦江南', 10, 10242)], '2026-12-15-22-57-56-x.jcl')

    expect(syncSchoolsFromPresence(db, dataDir)).toBe(1)
    const row = db.prepare('SELECT school FROM characters').get() as { school: string }
    expect(row.school).toBe('焚影圣诀')
  })

  it('双心法门派但没有战斗日志 → 心法留空，只写入门派提示（DUAL_NO_JCL）', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    seedCharacter(db, { name: '陆瑾叶', guid: '432345564260373491' })
    writePresenceDb(dataDir, [{ guid: '432345564260373491', name: '陆瑾叶·梦江南', force: 10 }])

    expect(syncSchoolsFromPresence(db, dataDir)).toBe(1)
    const row = db.prepare('SELECT school, school_hint FROM characters').get() as {
      school: string | null
      school_hint: string | null
    }
    expect(row).toEqual({ school: null, school_hint: '明教' })
  })

  it('未知 force 不写（UNKNOWN_FORCE）', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    seedCharacter(db, { name: '某某', guid: '111' })
    writePresenceDb(dataDir, [{ guid: '111', name: '某某·梦江南', force: 999 }])

    expect(syncSchoolsFromPresence(db, dataDir)).toBe(0)
  })

  it('已确认或已有值的角色原值不变（CONFIRMED_KEEP）', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    const confirmed = seedCharacter(db, {
      name: '燕小楼',
      guid: '222',
      school: '孤锋诀',
      confirmed: 1
    })
    const valued = seedCharacter(db, { name: '素霏', guid: '333', school: '手动填的', confirmed: 0 })
    writePresenceDb(dataDir, [
      { guid: '222', name: '燕小楼·梦江南', force: 23 },
      { guid: '333', name: '素霏·梦江南', force: 23 }
    ])

    expect(syncSchoolsFromPresence(db, dataDir)).toBe(1)
    const rows = db.prepare('SELECT id, school, school_confirmed, school_hint FROM characters ORDER BY id').all() as Array<{
      id: number
      school: string
      school_confirmed: number
      school_hint: string | null
    }>
    expect(rows).toEqual([
      { id: confirmed, school: '孤锋诀', school_confirmed: 1, school_hint: null },
      { id: valued, school: '手动填的', school_confirmed: 0, school_hint: '霸刀' }
    ])
  })

  it('role_dir 对不上时按 name + server 兜底匹配', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    db.prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES ('叶无念', '梦江南', NULL, 0, NULL, '2026-12-01', '2026-12-01')`
    ).run()
    writePresenceDb(dataDir, [{ guid: '432345564259376294', name: '叶无念·梦江南', force: 23 }])

    expect(syncSchoolsFromPresence(db, dataDir)).toBe(1)
    const row = db.prepare('SELECT school FROM characters').get() as { school: string }
    expect(row.school).toBe('北傲诀')
  })
})

describe('syncCurrentRoleCharacter', () => {
  it('监听到的新角色自动追加进角色表，并按 force 适配单心法门派', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    const guid = '432345564259376294'
    writePresenceDb(dataDir, [{ guid, name: '叶无念·梦江南', force: 23 }])

    const result = syncCurrentRoleCharacter(db, dataDir, {
      guid,
      name: '叶无念',
      server: '梦江南',
      school: '北傲诀'
    })

    expect(result).toMatchObject({ created: true, schoolChanged: true, school: '北傲诀' })
    const row = db.prepare('SELECT name, server, school, school_confirmed, role_dir FROM characters').get() as {
      name: string
      server: string
      school: string
      school_confirmed: number
      role_dir: string
    }
    expect(row).toEqual({
      name: '叶无念',
      server: '梦江南',
      school: '北傲诀',
      school_confirmed: 0,
      role_dir: `${guid}@zhcn_hd`
    })
  })

  it('切心法后未确认的自动心法会自动适配；已确认的保持原值', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    const auto = seedCharacter(db, {
      name: '陆瑾叶',
      guid: '432345564260373491',
      school: '焚影圣诀',
      confirmed: 0
    })
    const confirmed = seedCharacter(db, {
      name: '素霏',
      guid: '198158383609986661',
      school: '焚影圣诀',
      confirmed: 1
    })
    const autoGuid = '432345564260373491'
    const confirmedGuid = '198158383609986661'
    writeJcl(dataDir, autoGuid, [jclEntityLine(autoGuid, '陆瑾叶·梦江南', 10, 10243)], '2026-12-20-10-00-00-x.jcl')
    writeJcl(
      dataDir,
      confirmedGuid,
      [jclEntityLine(confirmedGuid, '素霏·梦江南', 10, 10243)],
      '2026-12-20-10-00-00-y.jcl'
    )
    writePresenceDb(dataDir, [
      { guid: autoGuid, name: '陆瑾叶·梦江南', force: 10 },
      { guid: confirmedGuid, name: '素霏·梦江南', force: 10 }
    ])

    const first = syncCurrentRoleCharacter(db, dataDir, {
      guid: autoGuid,
      name: '陆瑾叶',
      server: '梦江南',
      school: null
    })
    const second = syncCurrentRoleCharacter(db, dataDir, {
      guid: confirmedGuid,
      name: '素霏',
      server: '梦江南',
      school: null
    })

    expect(first).toMatchObject({ created: false, schoolChanged: true, school: '明尊琉璃体' })
    expect(second).toMatchObject({ created: false, schoolChanged: false, school: '明尊琉璃体' })
    const autoRow = db.prepare('SELECT school FROM characters WHERE id = ?').get(auto) as { school: string }
    const confirmedRow = db.prepare('SELECT school FROM characters WHERE id = ?').get(confirmed) as { school: string }
    expect(autoRow.school).toBe('明尊琉璃体')
    expect(confirmedRow.school).toBe('焚影圣诀')
  })

  it('双心法角色登录时没有战斗日志：心法留空，但写入门派提示供预填图标', () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    const guid = '432345564260373491'
    writePresenceDb(dataDir, [{ guid, name: '陆瑾叶·梦江南', force: 10 }])

    const result = syncCurrentRoleCharacter(db, dataDir, {
      guid,
      name: '陆瑾叶',
      server: '梦江南',
      school: null
    })

    expect(result).toMatchObject({
      created: true,
      schoolChanged: false,
      schoolHintChanged: true,
      school: null,
      schoolHint: '明教'
    })
    const row = db.prepare('SELECT school, school_hint, school_confirmed FROM characters').get() as {
      school: string | null
      school_hint: string | null
      school_confirmed: number
    }
    expect(row).toEqual({ school: null, school_hint: '明教', school_confirmed: 0 })
  })
})

describe('startSchoolSync', () => {
  it('启动即同步；统计库 mtime 变化后，新角色的心法在下一轮轮询补上', async () => {
    const { db } = makeDb()
    const dataDir = makeDataDir()
    seedCharacter(db, { name: '叶无念', guid: '432345564259376294' })
    const presenceFile = writePresenceDb(dataDir, [
      { guid: '432345564259376294', name: '叶无念·梦江南', force: 23 }
    ])
    let changes = 0
    const handle = startSchoolSync({
      dataDir,
      getDb: () => db,
      pollMs: 20,
      onChanged: () => {
        changes += 1
      }
    })
    closers.push(handle.stop)

    expect(changes).toBe(1)
    expect((db.prepare('SELECT school FROM characters').get() as { school: string }).school).toBe(
      '北傲诀'
    )

    // 新角色入库 + 统计库 mtime 变化（模拟登录/切心法）
    seedCharacter(db, { name: '素霏', guid: '198158383609986661' })
    const second = new Database(presenceFile)
    second
      .prepare(
        `INSERT INTO DungeonInfo (guid, account, region, server, name, force, level, equip_score,
                                  copy_info, progress_info, time, extra)
         VALUES ('198158383609986661', 'acc', 'zhcn_hd', '梦江南', '素霏', 0, 130, 20000, '{}', '{}', 1797346699, '{}')`
      )
      .run()
    second.close()
    const future = new Date(Date.now() + 5000)
    utimesSync(presenceFile, future, future)

    await new Promise((resolveSleep) => setTimeout(resolveSleep, 120))

    expect((db.prepare('SELECT school FROM characters WHERE name = ?').get('素霏') as { school: string }).school).toBe('幽罗引')
    expect(changes).toBe(2)
  })
})