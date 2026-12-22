import dayjs from 'dayjs'
import { Workbook } from 'exceljs'
import type { ExportFormat, LedgerRowData, RaidAggregates } from '@shared/types'
import { APP_DISPLAY_NAME } from '@shared/constants'

/**
 * 导出的三种形态（E05-S1）。
 *
 * 这里只做「把已经取好的行变成字节」，不碰数据库、不碰对话框、不碰 Electron——
 * 所以它能在单测里被完整验证。谁去取数、存到哪，在 `export-ledger.ts` 里。
 *
 * 三种格式共用同一份 `columns` 与同一份 `toMatrix`：
 * 列的顺序、金额的两位小数、来源的中文名只在这里定义一次，
 * 否则 CSV 少一列、图片多一列这种差异用户一眼就能看出来。
 */

export interface ExportColumn {
  key: string
  title: string
  width: number
  money?: boolean
}

/** 一张图最多这么多行：再多群里也没人看，转 Excel 更合适 */
export const MAX_IMAGE_ROWS = 300

/**
 * 导出的前置判断：返回 null 表示可以导，返回字符串就是给用户看的原因。
 *
 * 放在这里而不是 `export-ledger.ts`，是因为它决定了「要不要弹保存框」——
 * 用户在选完路径之后才被告知"没有可导的账"，会白操作一次。
 */
export function checkExportable(format: ExportFormat, rowCount: number): string | null {
  if (rowCount === 0) return '当前筛选没有可导出的账'
  if (format === 'png' && rowCount > MAX_IMAGE_ROWS) {
    return `图片最多导 ${MAX_IMAGE_ROWS} 行，这次有 ${rowCount} 行，请改用 Excel`
  }
  return null
}

/** 列定义：顺序即导出顺序，宽度单位是 Excel 的字符宽 */
export const EXPORT_COLUMNS: ExportColumn[] = [
  { key: 'date', title: '日期', width: 17 },
  { key: 'character', title: '角色', width: 12 },
  { key: 'xinfa', title: '心法', width: 10 },
  { key: 'dungeon', title: '副本', width: 24 },
  { key: 'income', title: '收入', width: 13, money: true },
  { key: 'expense', title: '支出', width: 13, money: true },
  { key: 'net', title: '净额', width: 13, money: true },
  { key: 'source', title: '记账来源', width: 12 }
]

type Cell = string | number

const SOURCE_LABEL: Record<string, string> = { auto: '自动记账', manual: '手动记账' }

/** 金额一律两位小数；CSV / Excel 里不写千分位，否则 Excel 会当文本 */
export function moneyText(value: number): string {
  return (Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2)
}

export function dateText(iso: string): string {
  const parsed = dayjs(iso)
  return parsed.isValid() ? parsed.format('YYYY-MM-DD HH:mm') : iso
}

function rowCells(row: LedgerRowData): Cell[] {
  return [
    dateText(row.startedAt),
    row.character,
    row.xinfa,
    row.dungeon,
    moneyText(row.income),
    moneyText(row.expense),
    moneyText(row.net),
    SOURCE_LABEL[row.source] ?? row.source
  ]
}

function totalCells(aggregates: RaidAggregates): Cell[] {
  return [
    '合计',
    `${aggregates.count} 场`,
    '',
    '',
    moneyText(aggregates.incomeTotal),
    moneyText(aggregates.expenseTotal),
    moneyText(aggregates.netTotal),
    ''
  ]
}

/**
 * 明细 + 合计行，CSV / Excel / 图片都从这一份矩阵渲染。
 *
 * 金额在矩阵里保持字符串（`"1234.50"`）：CSV 和图片要的正是这两位小数，
 * 转成数字 `1234.5` 会把末尾的 0 吃掉。写 Excel 时再逐格转成数值。
 */
export function toMatrix(rows: LedgerRowData[], aggregates: RaidAggregates): Cell[][] {
  return [...rows.map(rowCells), totalCells(aggregates)]
}

/** RFC 4180：含逗号、引号、换行的字段整体加引号，内部引号翻倍 */
function csvField(value: Cell): string {
  const text = String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** CSV 必须带 BOM，否则 WPS / Excel 会把 UTF-8 中文按 GBK 解出乱码 */
export function toCsv(rows: LedgerRowData[], aggregates: RaidAggregates): string {
  const header = EXPORT_COLUMNS.map((column) => column.title)
  const lines = [header, ...toMatrix(rows, aggregates)].map((cells) => cells.map(csvField).join(','))
  // 行尾用 CRLF：老版本 Excel 对纯 LF 的兼容性更差
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

/** Excel：金额写成数值并套 `0.00`，合计行加粗，首行冻结 */
export async function toXlsxBuffer(rows: LedgerRowData[], aggregates: RaidAggregates): Promise<Buffer> {
  const workbook = new Workbook()
  workbook.creator = APP_DISPLAY_NAME
  const sheet = workbook.addWorksheet('账本', { views: [{ state: 'frozen', ySplit: 1 }] })

  sheet.columns = EXPORT_COLUMNS.map((column) => ({ key: column.key, width: column.width }))

  const header = sheet.addRow(EXPORT_COLUMNS.map((column) => column.title))
  header.font = { bold: true }

  const matrix = toMatrix(rows, aggregates)
  const body = matrix.slice(0, -1)
  const total = matrix[matrix.length - 1]

  for (const cells of body) {
    const row = sheet.addRow(cells.map((value, index) => numericCell(EXPORT_COLUMNS[index], value)))
    EXPORT_COLUMNS.forEach((column, index) => {
      if (column.money) row.getCell(index + 1).numFmt = '0.00'
    })
  }

  const totalRow = sheet.addRow(total.map((value, index) => numericCell(EXPORT_COLUMNS[index], value)))
  totalRow.font = { bold: true }
  EXPORT_COLUMNS.forEach((column, index) => {
    if (column.money) totalRow.getCell(index + 1).numFmt = '0.00'
  })

  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

/** 金额列落成数值单元格，其余保持文本；数值化失败就原样留着，别写 `NaN` 进表 */
function numericCell(column: ExportColumn, value: Cell): Cell {
  if (!column.money || typeof value !== 'string' || value === '') return value
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : value
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function htmlCell(column: ExportColumn, value: Cell): string {
  const text =
    column.money && value !== ''
      ? Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : String(value)
  const align = column.money ? 'right' : 'left'
  return `<td style="text-align:${align}">${escapeHtml(text)}</td>`
}

/**
 * 图片用的一整页 HTML。
 *
 * 交给 Electron 的渲染进程画，而不是在 canvas 里手算文本宽度：
 * 中文换行、字号、字体都跟界面一致，出图才像「这张表的截图」。
 */
export function renderHtml(rows: LedgerRowData[], aggregates: RaidAggregates): string {
  const matrix = toMatrix(rows, aggregates)
  const body = matrix.slice(0, -1)
  const total = matrix[matrix.length - 1]

  const head = EXPORT_COLUMNS.map(
    (column) => `<th style="text-align:${column.money ? 'right' : 'left'}">${escapeHtml(column.title)}</th>`
  ).join('')
  const bodyHtml = body
    .map(
      (cells) =>
        `<tr>${cells.map((value, index) => htmlCell(EXPORT_COLUMNS[index], value)).join('')}</tr>`
    )
    .join('')
  const totalHtml = `<tr class="total">${total
    .map((value, index) => htmlCell(EXPORT_COLUMNS[index], value))
    .join('')}</tr>`

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 20px 24px; background: #fff; color: #1f2329;
         font: 13px/1.5 "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif; }
  h1 { margin: 0 0 4px; font-size: 16px; font-weight: 600; }
  .meta { margin: 0 0 14px; color: #8a9099; font-size: 12px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { padding: 7px 10px; border-bottom: 1px solid #eceef1; white-space: nowrap; }
  th { background: #f6f7f9; color: #5c6370; font-weight: 500; }
  td { font-variant-numeric: tabular-nums; }
  tr.total td { font-weight: 600; border-top: 1px solid #d7dbe0; border-bottom: none; background: #fafbfc; }
</style></head>
<body>
  <h1>${APP_DISPLAY_NAME}</h1>
  <p class="meta">共 ${aggregates.count} 场 · 导出于 ${dayjs().format('YYYY-MM-DD HH:mm')}</p>
  <table><thead><tr>${head}</tr></thead><tbody>${bodyHtml}${totalHtml}</tbody></table>
</body></html>`
}
