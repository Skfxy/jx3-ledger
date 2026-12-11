import { app, BrowserWindow, dialog } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import dayjs from 'dayjs'
import type Database from 'better-sqlite3'
import type { ExportRequest, ExportResult, LedgerRowData, RaidAggregates } from '@shared/types'
import { listRaidsForExport } from './ledger-query'
import { checkExportable, renderHtml, toCsv, toXlsxBuffer } from './export-format'

/**
 * 导出当前筛选（E05-S1）。
 *
 * 顺序固定：先取数 → 空了就到此为止（不弹保存框）→ 再问路径 → 最后才写盘。
 * 反过来的话，用户会在"选完路径才发现没东西可导"这件事上浪费一次操作。
 *
 * 写盘只在主进程发生（INV-11）；渲染层只知道"我要 CSV / Excel / 图片"。
 */

type Db = Database.Database

const FORMAT_EXT = { csv: 'csv', xlsx: 'xlsx', png: 'png' } as const

const FORMAT_FILTER: Record<ExportRequest['format'], Array<{ name: string; extensions: string[] }>> = {
  csv: [{ name: 'CSV 表格', extensions: ['csv'] }],
  xlsx: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
  png: [{ name: 'PNG 图片', extensions: ['png'] }]
}

function defaultFileName(format: ExportRequest['format'], rowCount: number): string {
  // 文件名带条数，用户在同一天导好几种筛选时能一眼分清哪份是哪份
  return `账本-${dayjs().format('YYYYMMDD-HHmm')}-${rowCount}条.${FORMAT_EXT[format]}`
}

/**
 * 把一整页 HTML 画成 PNG。
 *
 * 用一个不显示的窗口而不是 canvas：中文换行、字重、表格边框交给渲染引擎，
 * 出来的图与界面同源，不用手算每列宽度。
 */
async function capturePng(html: string, rowCount: number): Promise<Buffer> {
  const width = 1120
  const height = Math.min(20000, 150 + rowCount * 30 + 40)
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    frame: false,
    webPreferences: {
      // 离屏渲染：不显示的窗口在 Windows 上可能一次都没画过，capturePage 会拿到全白
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  })

  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    // 等一帧把字体与表格线画完再截，否则偶发缺字或空表
    await new Promise((resolve) => setTimeout(resolve, 80))
    const image = await win.webContents.capturePage()
    return image.toPNG()
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}

export async function exportLedger(db: Db | null, request: ExportRequest): Promise<ExportResult> {
  if (!db) return { ok: false, error: '数据库还没准备好' }

  const format = request.format
  if (!(format in FORMAT_EXT)) return { ok: false, error: '不支持的导出格式' }

  let rows: LedgerRowData[]
  let aggregates: RaidAggregates
  try {
    const data = listRaidsForExport(db, request.filter ?? {})
    rows = data.rows
    aggregates = data.aggregates
  } catch (error) {
    console.error('[export] 取数失败:', error)
    return { ok: false, error: '读取账本失败，详情见日志' }
  }

  const blocked = checkExportable(format, rows.length)
  if (blocked) return { ok: false, error: blocked }

  const picked = await dialog.showSaveDialog({
    title: '导出账本',
    defaultPath: join(app.getPath('documents'), defaultFileName(format, rows.length)),
    filters: [...FORMAT_FILTER[format]]
  })
  if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true }

  try {
    if (format === 'csv') {
      await writeFile(picked.filePath, toCsv(rows, aggregates), 'utf8')
    } else if (format === 'xlsx') {
      await writeFile(picked.filePath, await toXlsxBuffer(rows, aggregates))
    } else {
      await writeFile(picked.filePath, await capturePng(renderHtml(rows, aggregates), rows.length))
    }
    return { ok: true, path: picked.filePath, rowCount: rows.length }
  } catch (error) {
    console.error('[export] 写文件失败:', error)
    return { ok: false, error: '写文件失败，详情见日志' }
  }
}
