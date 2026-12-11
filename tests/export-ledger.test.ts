import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Workbook } from 'exceljs'
import type Database from 'better-sqlite3'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { listRaidsForExport, queryRaids } from '@main/services/ledger-query'
import { toCsv, toMatrix, toXlsxBuffer, renderHtml, checkExportable, MAX_IMAGE_ROWS } from '@main/services/export-format'

/**
 * 导出当前筛选（E05-S1）。
 *
 * 三类格式都从同一份矩阵出来，所以这里证明两件事：
 * 1）导出的行 = 同一筛选下列表的全部行（不是当前页、不多不少）；
 * 2）合计行 = 同一筛选的聚合，且 CSV / Excel / 图片三处数字一致。
 * 数字对不上时用户不会报错，只会觉得"这工具算错了"——所以逐项钉住。
 */

const MIGRATIONS_DIR = resolve('src/main/database/migrations')

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-export-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), MIGRATIONS_DIR)
  handles.push(handle)
  return handle.db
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
      // 删不掉就留在临时目录
    }
  }
})

function addCharacter(db: Database.Database, name: string, school: string | null = '霸刀'): number {
  const info = db
    .prepare(
      `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
       VALUES (?, '梦江南', ?, 1, ?, '2026-01-01T00:00:00+08:00', '2026-01-01T00:00:00+08:00')`
    )
    .run(name, school, `${name}-dir`)
  return Number(info.lastInsertRowid)
}

function addRaid(
  db: Database.Database,
  characterId: number,
  seed: {
    dungeon: string
    startedAt: string
    income: number
    expense: number
    includeInStats?: number
    status?: string
    source?: string
  }
): void {
  db.prepare(
    `INSERT INTO raids (
       character_id, dungeon_name, difficulty, started_at,
       include_in_stats, status, source, income_total, expense_total, net_total
     ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    characterId,
    seed.dungeon,
    seed.startedAt,
    seed.includeInStats ?? 1,
    seed.status ?? 'draft',
    seed.source ?? 'auto',
    seed.income,
    seed.expense,
    seed.income - seed.expense
  )
}

/** 两个角色、11 月与 12 月各几条，含一条被排除的、一条 5 人本 */
function seed(db: Database.Database): { su: number; ye: number } {
  const su = addCharacter(db, '素霏')
  const ye = addCharacter(db, '叶无念', '莫问')

  addRaid(db, su, {
    dungeon: '25人英雄洛阳之战',
    startedAt: '2026-11-05T21:00:00+08:00',
    income: 27720,
    expense: 12000.5
  })
  addRaid(db, su, {
    dungeon: '25人英雄白帝江关',
    startedAt: '2026-11-12T21:30:00+08:00',
    income: 30000,
    expense: 0
  })
  addRaid(db, ye, {
    dungeon: '25人普通洛阳之战',
    startedAt: '2026-11-20T20:00:00+08:00',
    income: 15000,
    expense: 2000,
    source: 'manual'
  })
  addRaid(db, ye, {
    dungeon: '10人普通无量宫',
    startedAt: '2026-12-02T20:00:00+08:00',
    income: 5000,
    expense: 1000,
    includeInStats: 0,
    status: 'excluded'
  })
  return { su, ye }
}

describe('listRaidsForExport', () => {
  it('导出取到的是这个筛选下的全部行，不受分页限制', () => {
    const db = makeDb()
    const { su } = seed(db)

    const onePage = queryRaids(db, { character: '素霏', page: 1, pageSize: 1 })
    const all = listRaidsForExport(db, { character: '素霏' })

    expect(onePage.rows).toHaveLength(1)
    expect(onePage.total).toBe(2)
    expect(all.rows).toHaveLength(2)
    expect(all.rows.every((row) => row.character === '素霏')).toBe(true)
    // 与聚合同源：导出行数就是聚合的场次数
    expect(all.aggregates.count).toBe(all.rows.length)
    expect(all.aggregates.incomeTotal).toBe(
      all.rows.reduce((sum, row) => sum + row.income, 0)
    )
    expect(su).toBeGreaterThan(0)
  })

  it('沿用当前排序', () => {
    const db = makeDb()
    seed(db)

    const byNetDesc = listRaidsForExport(db, { sortBy: 'net', sortOrder: 'desc' })
    const nets = byNetDesc.rows.map((row) => row.net)

    expect(nets).toEqual([...nets].sort((a, b) => b - a))
  })

  it('排除的场次在不筛「计入统计」时也会导出，筛了就一条不留', () => {
    const db = makeDb()
    seed(db)

    expect(listRaidsForExport(db, {}).rows).toHaveLength(4)
    const counted = listRaidsForExport(db, { stats: 'included' })
    expect(counted.rows).toHaveLength(3)
    expect(counted.rows.every((row) => row.includeInStats)).toBe(true)
  })

  it('筛选命中 0 行时返回空行与零聚合', () => {
    const db = makeDb()
    seed(db)

    const empty = listRaidsForExport(db, { character: '不存在的人' })
    expect(empty.rows).toHaveLength(0)
    expect(empty.aggregates).toEqual({ count: 0, incomeTotal: 0, expenseTotal: 0, netTotal: 0 })
  })
})

describe('toCsv', () => {
  it('带 BOM、两位小数，末行是合计且等于聚合', () => {
    const db = makeDb()
    seed(db)
    const { rows, aggregates } = listRaidsForExport(db, { character: '素霏' })

    const csv = toCsv(rows, aggregates)
    const lines = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n')

    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(lines[0]).toBe('日期,角色,心法,副本,收入,支出,净额,记账来源')
    expect(lines).toHaveLength(rows.length + 2)

    const total = lines[lines.length - 1].split(',')
    expect(total[0]).toBe('合计')
    expect(total[1]).toBe('2 场')
    // 27720 + 30000，12000.5 + 0
    expect(total[4]).toBe('57720.00')
    expect(total[5]).toBe('12000.50')
    expect(total[6]).toBe('45719.50')
  })

  it('含逗号、引号、换行的字段按 RFC 4180 转义', () => {
    const db = makeDb()
    const id = addCharacter(db, '素霏')
    addRaid(db, id, {
      dungeon: '25人"英雄",洛阳\n之战',
      startedAt: '2026-11-05T21:00:00+08:00',
      income: 1000,
      expense: 0
    })

    const { rows, aggregates } = listRaidsForExport(db, {})
    const csv = toCsv(rows, aggregates)

    expect(csv).toContain('"25人""英雄"",洛阳\n之战"')
  })
})

describe('toXlsxBuffer', () => {
  it('金额是数值单元格、带 0.00 格式，合计行等于列求和', async () => {
    const db = makeDb()
    seed(db)
    const { rows, aggregates } = listRaidsForExport(db, { stats: 'included' })

    const buffer = await toXlsxBuffer(rows, aggregates)
    const workbook = new Workbook()
    await workbook.xlsx.load(buffer)
    const sheet = workbook.getWorksheet('账本')

    expect(sheet).toBeTruthy()
    const header = sheet!.getRow(1)
    expect(header.getCell(1).value).toBe('日期')
    expect(header.getCell(5).value).toBe('收入')

    const first = sheet!.getRow(2)
    expect(typeof first.getCell(5).value).toBe('number')
    expect(first.getCell(5).numFmt).toBe('0.00')

    const totalRow = sheet!.getRow(rows.length + 2)
    expect(totalRow.getCell(1).value).toBe('合计')
    expect(totalRow.getCell(5).value).toBeCloseTo(aggregates.incomeTotal, 2)
    expect(totalRow.getCell(6).value).toBeCloseTo(aggregates.expenseTotal, 2)
    expect(totalRow.getCell(7).value).toBeCloseTo(aggregates.netTotal, 2)
  })

  it('列宽跟着列定义走，长副本名不会被默认宽度截断', async () => {
    const db = makeDb()
    seed(db)
    const { rows, aggregates } = listRaidsForExport(db, {})
    const workbook = new Workbook()
    await workbook.xlsx.load(await toXlsxBuffer(rows, aggregates))
    const sheet = workbook.getWorksheet('账本')!

    expect(sheet.getColumn(4).width).toBe(24)
  })
})

describe('renderHtml', () => {
  it('含表头、明细与合计行，金额两位小数', () => {
    const db = makeDb()
    seed(db)
    const { rows, aggregates } = listRaidsForExport(db, { character: '素霏' })

    const html = renderHtml(rows, aggregates)

    expect(html).toContain('<th style="text-align:left">副本</th>')
    expect(html).toContain('合计')
    expect(html).toContain('57,720.00')
    expect(html).toContain('2 场')
    // 表头 1 行 + 明细 N 行 + 合计 1 行
    expect((html.match(/<tr/g) ?? []).length).toBeGreaterThanOrEqual(rows.length + 2)
  })

  it('转义 HTML 特殊字符，副本名里的尖括号不会把表格撑破', () => {
    const db = makeDb()
    const id = addCharacter(db, '素霏')
    addRaid(db, id, {
      dungeon: '<b>英雄</b>',
      startedAt: '2026-11-05T21:00:00+08:00',
      income: 1,
      expense: 0
    })
    const { rows, aggregates } = listRaidsForExport(db, {})

    const html = renderHtml(rows, aggregates)
    expect(html).toContain('&lt;b&gt;英雄&lt;/b&gt;')
    expect(html).not.toContain('<b>英雄</b>')
  })
})

describe('checkExportable', () => {
  it('0 行时三种格式都拦住，提示没有可导出的账', () => {
    expect(checkExportable('csv', 0)).toBe('当前筛选没有可导出的账')
    expect(checkExportable('xlsx', 0)).toBe('当前筛选没有可导出的账')
    expect(checkExportable('png', 0)).toBe('当前筛选没有可导出的账')
  })

  it('图片超过 300 行拒绝，CSV / Excel 不设上限', () => {
    expect(checkExportable('png', MAX_IMAGE_ROWS + 1)).toContain('请改用 Excel')
    expect(checkExportable('png', MAX_IMAGE_ROWS)).toBeNull()
    expect(checkExportable('xlsx', 5000)).toBeNull()
    expect(checkExportable('csv', 5000)).toBeNull()
  })
})

describe('三种格式同源', () => {
  it('矩阵的合计行在三种格式里数字一致', async () => {
    const db = makeDb()
    seed(db)
    const { rows, aggregates } = listRaidsForExport(db, { stats: 'included' })

    const matrix = toMatrix(rows, aggregates)
    const total = matrix[matrix.length - 1]
    // 三场计入统计：27720 + 30000 + 15000
    expect(total[4]).toBe('72720.00')

    const workbook = new Workbook()
    await workbook.xlsx.load(await toXlsxBuffer(rows, aggregates))
    const sheet = workbook.getWorksheet('账本')!
    // 第 1 行是表头，所以合计行是「矩阵长度 + 1」
    expect(sheet.getRow(matrix.length + 1).getCell(5).value).toBeCloseTo(Number(total[4]), 2)

    expect(renderHtml(rows, aggregates)).toContain('72,720.00')
  })
})
