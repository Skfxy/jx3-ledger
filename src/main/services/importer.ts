import { statSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import { GKP_CURRENT_FILE } from '@shared/constants'
import type { BackfillProgress } from '@shared/types'
import { characterNameOf, collectGkpFiles } from '@main/services/game-dir'
import { parseArchiveName, parseGkpBuffer } from '@main/services/gkp-parse'
import type { Snapshot } from '@main/services/gkp-watcher'
import {
  ensureRaidFromFile,
  hasContentHash,
  importArchive,
  recordImportFailure
} from '@main/services/ledger-store'
import type { ImportOutcome } from '@main/services/ledger-store'
import { logError } from '@main/services/logger'

/**
 * 导入调度（E01-S7）。
 *
 * 两条入口：
 *   importSnapshot   监听触发的单场导入（快照副本已经在 tmp 里）
 *   backfillArchives 启动补偿：把工具没开时产生的归档按时间补进来
 *
 * 数据库连接用 provider 注入，而不是 import `database/runtime`。
 * 原因很实际：runtime 依赖 electron 的 app.getPath，一旦被拉进来，
 * 这个模块就没法在纯 node 的测试里跑。
 */

type Db = Database.Database

let dbProvider: () => Db | null = () => null

export function setDatabaseProvider(provider: () => Db | null): void {
  dbProvider = provider
}

function currentDb(): Db | null {
  return dbProvider()
}

function sha1(buffer: Buffer): string {
  return createHash('sha1').update(buffer).digest('hex')
}

/** 回顾窗口：只有最近几天产生的加密归档才建场次 */
const META_ONLY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

/**
 * 加密归档读不出内容，但文件名够用来记「这一场发生过」：
 * `2026-12-09-21-47-14_25人普通洛阳之战.gkp.jx3dat` → 开始时间 + 副本名。
 *
 * 只对最近的归档生效。历史存量里上千份都是加密的，全建出来就是一堆凭空冒出的空账，
 * 反而把真账淹没。窗口外的照旧只记一条 parse_error。
 */
function seedRaidFromEncrypted(
  db: Db,
  meta: { sourcePath: string; characterLabel: string; contentHash: string; rawCopyPath?: string },
  fileName: string
): void {
  const nameInfo = parseArchiveName(fileName)
  if (!nameInfo.startedAt) return
  const startedAt = Date.parse(nameInfo.startedAt)
  if (!Number.isFinite(startedAt) || Date.now() - startedAt > META_ONLY_WINDOW_MS) return

  const outcome = ensureRaidFromFile(db, meta, {
    dungeonName: nameInfo.dungeonName ?? '未知副本',
    startedAt: nameInfo.startedAt
  })
  console.info(`[import] 加密归档，仅建场次：${fileName} → ${outcome.status}`)
}

/**
 * 一份归档快照导入。`current.gkp` 一律不导入（随时会被改写，半截数据只会误导）。
 * 解析失败也写一条 `parse_error`，否则「没记上」和「没扫到」在日志里分不开。
 */
export function importSnapshot(snapshot: Snapshot): ImportOutcome | null {
  if (!snapshot.isArchive) return null

  const db = currentDb()
  if (!db) {
    logError('import', new Error('数据库未就绪，跳过导入'), { file: snapshot.sourcePath })
    return null
  }

  let buffer: Buffer
  try {
    buffer = readFileSync(snapshot.snapshotPath)
  } catch (error) {
    logError('import', error, { file: snapshot.snapshotPath })
    return { status: 'failed', error: `读不到快照：${String(error)}` }
  }

  const contentHash = sha1(buffer)
  const meta = {
    sourcePath: snapshot.sourcePath,
    characterLabel: snapshot.character,
    contentHash,
    rawCopyPath: snapshot.sourceCopyPath
  }

  const parsed = parseGkpBuffer(buffer, snapshot.fileName, {
    character: characterNameOf(snapshot.character)
  })
  if (!parsed.ok) {
    recordImportFailure(db, meta, `解析失败（${parsed.reason}）：${parsed.message}`)
    if (parsed.reason === 'encrypted') seedRaidFromEncrypted(db, meta, snapshot.fileName)
    return { status: 'failed', error: parsed.message }
  }

  const { archive } = parsed
  console.info(
    `[parse] ${archive.fileName} 容器=${archive.container} 场次=${archive.dungeonName || '未知'} ` +
      `开始=${archive.startedAt ?? '未知'} 掉落=${archive.loot.length}/${archive.rawRecordCount} ` +
      `收支=${archive.accounts.length}/${archive.rawAccountCount} 警告=${archive.warnings.length}`
  )
  if (archive.warnings.length > 0) {
    const summary = archive.warnings
      .slice(0, 3)
      .map((item) => `${item.field}: ${item.detail}`)
      .join('；')
    console.warn(`[parse] ${archive.fileName} 字段降级 ${summary}`)
  }

  return importArchive(db, archive, meta)
}

export interface BackfillOptions {
  /** 总预算，默认 5 分钟；超了记日志并停下，下次启动继续 */
  maxDurationMs?: number
  /** 每处理多少份让出一次事件循环 */
  batchSize?: number
  onProgress?: (progress: BackfillProgress) => void
}

export interface BackfillStats {
  scanned: number
  imported: number
  duplicated: number
  failed: number
  skipped: number
  /** 是否因为超出时间预算提前停下 */
  timedOut: boolean
}

const DEFAULT_MAX_DURATION_MS = 5 * 60 * 1000
const DEFAULT_BATCH_SIZE = 20

/**
 * 启动补偿：扫描所有角色目录的归档，按 mtime 从旧到新补导入。
 *
 * 先算字节哈希查库，命中就跳过解析——1000 份归档里绝大多数是已导入的，
 * 解析每份要解 LZF、跑 luadata，比 sha1 贵两个数量级。
 *
 * 串行排队：启动补偿和"改完目录立刻补偿"可能同时发生，两次并发扫同一批文件时
 * 双方都会先判定"没入过库"，后到的一方会撞 `raids.content_hash` 唯一索引，
 * 记一条假的 parse_error。串行化后第二个任务拿到的是已完成的结果，直接全部跳过。
 */
let queue: Promise<BackfillStats> = Promise.resolve(emptyStats())

function emptyStats(): BackfillStats {
  return { scanned: 0, imported: 0, duplicated: 0, failed: 0, skipped: 0, timedOut: false }
}

export function backfillArchives(
  dataDir: string,
  options: BackfillOptions = {}
): Promise<BackfillStats> {
  const next = queue.then(() => runBackfill(dataDir, options))
  // 队列本身不能因为某个任务失败就断掉，否则后续补偿永远不跑
  queue = next.catch(() => emptyStats())
  return next
}

async function runBackfill(
  dataDir: string,
  options: BackfillOptions = {}
): Promise<BackfillStats> {
  const stats: BackfillStats = emptyStats()

  const db = currentDb()
  if (!db) {
    logError('backfill', new Error('数据库未就绪，本次不做启动补偿'))
    return stats
  }

  const files = collectGkpFiles(dataDir)
    .filter((file) => file.name !== GKP_CURRENT_FILE)
    .map((file) => ({ ...file, mtimeMs: safeMtime(file.path) }))
    .sort((a, b) => a.mtimeMs - b.mtimeMs)

  const maxDuration = options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const startedAt = Date.now()
  const total = files.length

  const emit = (phase: BackfillProgress['phase']): void => {
    options.onProgress?.({
      phase,
      scanned: stats.scanned,
      total,
      imported: stats.imported,
      duplicated: stats.duplicated,
      failed: stats.failed
    })
  }

  emit('scanning')
  let index = 0
  for (const file of files) {
    index += 1
    if (Date.now() - startedAt > maxDuration) {
      stats.timedOut = true
      logError('backfill', new Error('启动补偿超出时间预算，剩余文件留到下次启动'), {
        processed: index,
        total
      })
      break
    }

    stats.scanned += 1

    let buffer: Buffer
    try {
      buffer = readFileSync(file.path)
    } catch (error) {
      stats.failed += 1
      logError('backfill', error, { file: file.path })
      continue
    }

    const contentHash = sha1(buffer)
    if (hasContentHash(db, contentHash)) {
      stats.skipped += 1
      continue
    }

    const meta = {
      sourcePath: file.path,
      characterLabel: file.owner,
      contentHash
    }
    const parsed = parseGkpBuffer(buffer, file.name, { character: characterNameOf(file.owner) })
    if (!parsed.ok) {
      stats.failed += 1
      recordImportFailure(db, meta, `解析失败（${parsed.reason}）：${parsed.message}`)
      if (parsed.reason === 'encrypted') seedRaidFromEncrypted(db, meta, file.name)
      continue
    }

    const outcome = importArchive(db, parsed.archive, meta)
    if (outcome.status === 'success') stats.imported += 1
    else if (outcome.status === 'duplicate') stats.duplicated += 1
    else stats.failed += 1

    if (index % batchSize === 0) {
      emit('importing')
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  emit('done')
  if (stats.imported > 0) {
    console.info(
      `[backfill] 新增 ${stats.imported} 场、重复 ${stats.duplicated} 份、失败 ${stats.failed} 份、跳过 ${stats.skipped} 份`
    )
  }
  return stats
}

function safeMtime(file: string): number {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}
