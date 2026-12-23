import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import Database from 'better-sqlite3'

/**
 * 应用数据落盘位置与「C 盘 → 安装目录」一次性迁移。
 *
 * 规则：
 * - 开发模式（未打包）：继续用 `%APPDATA%\jx3-ledger`，不污染仓库；
 * - 打包版：优先 `<安装目录>\data`（启动最早阶段 app.setPath('userData', ...)）；
 * - 安装目录不可写（如装到只读的 Program Files 且无权限）：回退 `%APPDATA%\jx3-ledger`；
 * - 旧版数据在 `%APPDATA%\jx3-ledger`：目标为空时，经用户确认后拷贝核心数据、校验 DB、
 *   写迁移标记并清理旧目录；任何失败都保留旧目录并回退到旧路径，绝不丢账本。
 */

export const DATA_DIR_NAME = 'data'
export const MIGRATION_MARKER = '.migrated-from-appdata'
const DB_FILE = 'jx3-ledger.db'
const CORE_DIRS = ['logs', 'reports', 'tmp', 'sources'] as const

export type DataLocationMode = 'development' | 'install-dir' | 'appdata-fallback'

export interface ResolveDataLocationInput {
  /** app.getPath('appData')，通常是 C:\Users\<user>\AppData\Roaming */
  appDataDir: string
  /** app.getPath('exe') */
  exePath: string
  isPackaged: boolean
}

export interface DataLocationPlan {
  /** 最终应传给 app.setPath('userData', root) 的目录 */
  root: string
  /** 旧版固定目录 %APPDATA%\jx3-ledger */
  legacyDir: string
  /** 打包版期望的安装目录下 data；开发模式为 null */
  targetDir: string | null
  mode: DataLocationMode
  fallbackReason?: string
}

export interface MigrationReport {
  status: 'none' | 'migrated' | 'failed'
  message: string
  from: string
  to: string
  oldRemoved?: boolean
  /** 非核心目录（logs/reports/tmp/sources）复制失败时保留旧目录并在此列出 */
  skippedDirs?: string[]
}

const RETRYABLE_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EMFILE', 'ENFILE'])
const RETRY_DELAYS_MS = [60, 160, 320]

/** 主进程同步迁移里的短暂退避：杀软扫描/索引器短暂占用目录时 EPERM 重试即可通过 */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function withFsRetry<T>(operation: () => T): T {
  let lastError: unknown
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      return operation()
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException | null)?.code ?? ''
      if (attempt === RETRY_DELAYS_MS.length || !RETRYABLE_FS_CODES.has(code)) break
      sleepSync(RETRY_DELAYS_MS[attempt])
    }
  }
  throw lastError
}

/** 检查目录是否可写：创建目录并写入/删除探针文件 */
export function isWritableDirectory(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    const probe = join(dir, `.write-test-${process.pid}-${Date.now()}`)
    writeFileSync(probe, 'ok', 'utf-8')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

/** 计算数据目录方案（不涉及迁移；仅做可写探测） */
export function resolveDataLocation(
  input: ResolveDataLocationInput,
  checkWritable: (dir: string) => boolean = isWritableDirectory
): DataLocationPlan {
  const legacyDir = join(input.appDataDir, 'jx3-ledger')
  if (!input.isPackaged) {
    return { root: legacyDir, legacyDir, targetDir: null, mode: 'development' }
  }

  const targetDir = join(dirname(input.exePath), DATA_DIR_NAME)
  if (checkWritable(targetDir)) {
    return { root: targetDir, legacyDir, targetDir, mode: 'install-dir' }
  }
  return {
    root: legacyDir,
    legacyDir,
    targetDir,
    mode: 'appdata-fallback',
    fallbackReason: `安装目录不可写，已回退到系统用户目录：${legacyDir}`
  }
}

/** 目录里是否有账本库或配置（迁移判断只看这两个核心标志） */
export function hasLedgerData(dir: string): boolean {
  return existsSync(join(dir, DB_FILE)) || existsSync(join(dir, 'config.json'))
}

/** 是否需要执行一次性迁移 */
export function needsDataMigration(plan: DataLocationPlan): boolean {
  return (
    plan.mode === 'install-dir' &&
    plan.targetDir !== null &&
    hasLedgerData(plan.legacyDir) &&
    !hasLedgerData(plan.targetDir)
  )
}

function directorySize(dir: string): number {
  let total = 0
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) total += directorySize(full)
      else if (entry.isFile()) total += statSync(full).size
    }
  } catch {
    // 忽略不可读文件
  }
  return total
}

/**
 * 逐项递归目录拷贝。
 *
 * 不用 Node 的 `cpSync`：Windows 上它在杀软/索引器扫到新建目录时可能直接抛
 * `EPERM 函数不正确`，且一失败就放弃整个迁移。这里改为自己建目录、逐文件复制并重试。
 */
function copyDirectoryRecursive(sourceDir: string, targetDir: string): void {
  withFsRetry(() => mkdirSync(targetDir, { recursive: true }))
  const entries = withFsRetry(() => readdirSync(sourceDir, { withFileTypes: true }))
  for (const entry of entries) {
    // 不跟随符号链接/目录联接，避免循环与意外复制到安装目录之外
    if (entry.isSymbolicLink()) continue
    const src = join(sourceDir, entry.name)
    const dest = join(targetDir, entry.name)
    if (entry.isDirectory()) {
      copyDirectoryRecursive(src, dest)
    } else if (entry.isFile()) {
      withFsRetry(() => {
        mkdirSync(dirname(dest), { recursive: true })
        copyFileSync(src, dest)
      })
    }
  }
}

interface CoreCopyResult {
  /** 复制失败的非核心目录名（其 staging 残余已被清理） */
  failedDirs: string[]
}

/**
 * 只拷贝核心数据，跳过 Chromium Cache/Code Cache 等可重建缓存。
 * 顶层的配置/账本/JSON 是核心，必须成功；四个数据目录失败不在这里抛，
 * 由调用方带着「保留旧目录」的警告继续完成迁移。
 */
function copyCoreData(sourceDir: string, targetDir: string): CoreCopyResult {
  mkdirSync(targetDir, { recursive: true })
  const failedDirs: string[] = []
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const src = join(sourceDir, entry.name)
    const dest = join(targetDir, entry.name)
    if (entry.isFile()) {
      // 配置、账本库（含 WAL/SHM）以及其它顶层 JSON（悬浮球/窗口状态等）
      if (entry.name === 'config.json' || entry.name === DB_FILE || entry.name.startsWith(`${DB_FILE}-`) || entry.name.endsWith('.json')) {
        withFsRetry(() => copyFileSync(src, dest))
      }
    } else if (entry.isDirectory() && (CORE_DIRS as readonly string[]).includes(entry.name)) {
      try {
        copyDirectoryRecursive(src, dest)
      } catch {
        failedDirs.push(entry.name)
        try {
          rmSync(dest, { recursive: true, force: true })
        } catch {
          // ignore
        }
      }
    }
  }
  return { failedDirs }
}

function tableCount(db: Database.Database, table: string): number | null {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as
      | { count: number }
      | undefined
    return row ? Number(row.count) : null
  } catch {
    return null
  }
}

/** 校验目标库可打开、integrity_check 通过，且核心表行数与源库一致 */
function verifyCopiedDatabase(sourceDir: string, targetDir: string): boolean {
  const sourceDbPath = join(sourceDir, DB_FILE)
  const targetDbPath = join(targetDir, DB_FILE)
  if (!existsSync(sourceDbPath)) return true
  if (!existsSync(targetDbPath)) return false

  let targetDb: Database.Database | null = null
  let sourceDb: Database.Database | null = null
  try {
    targetDb = new Database(targetDbPath, { readonly: true, fileMustExist: true })
    const integrity = targetDb.pragma('integrity_check', { simple: true })
    if (String(integrity).toLowerCase() !== 'ok') return false

    try {
      sourceDb = new Database(sourceDbPath, { readonly: true, fileMustExist: true })
      for (const table of ['characters', 'raids', 'raid_accounts', 'raid_loot']) {
        const sourceCount = tableCount(sourceDb, table)
        if (sourceCount === null) continue
        if (tableCount(targetDb, table) !== sourceCount) return false
      }
    } catch {
      // 源库打不开（例如被占用）时，至少目标库完整性已校验通过
    }
    return true
  } catch {
    return false
  } finally {
    try {
      sourceDb?.close()
    } catch {
      // ignore
    }
    try {
      targetDb?.close()
    } catch {
      // ignore
    }
  }
}

function removeCoreData(dir: string): void {
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === 'config.json' ||
        entry.name === MIGRATION_MARKER ||
        entry.name === DB_FILE ||
        entry.name.startsWith(`${DB_FILE}-`) ||
        entry.name.endsWith('.json') ||
        ((CORE_DIRS as readonly string[]).includes(entry.name) && entry.isDirectory())
      ) {
        rmSync(join(dir, entry.name), { recursive: true, force: true })
      }
    }
  } catch {
    // 清理失败交给下一次启动/人工处理
  }
}

/**
 * 执行一次性迁移：source（旧 %APPDATA%）→ target（<安装目录>\data）。
 *
 * 先拷到同级 staging 目录并校验，校验通过后再搬进目标、写标记、删旧目录；
 * 任一步失败都会清理 staging / 本次搬入的核心文件，源目录保持原样。
 */
export function migrateLegacyData(sourceDir: string, targetDir: string): MigrationReport {
  if (resolve(sourceDir) === resolve(targetDir)) {
    return { status: 'none', message: '源目录与目标目录相同', from: sourceDir, to: targetDir }
  }
  if (!hasLedgerData(sourceDir)) {
    return { status: 'none', message: '旧目录没有可迁移的账本数据', from: sourceDir, to: targetDir }
  }
  if (hasLedgerData(targetDir)) {
    return { status: 'none', message: '目标目录已有账本数据，跳过迁移', from: sourceDir, to: targetDir }
  }

  const stagingDir = `${targetDir}-migrating`
  try {
    rmSync(stagingDir, { recursive: true, force: true })
    const { failedDirs } = copyCoreData(sourceDir, stagingDir)
    if (!verifyCopiedDatabase(sourceDir, stagingDir)) {
      throw new Error('迁移后数据库完整性校验失败')
    }

    mkdirSync(targetDir, { recursive: true })
    // 把 staging 里的核心项搬进目标
    for (const entry of readdirSync(stagingDir)) {
      rmSync(join(targetDir, entry), { recursive: true, force: true })
      withFsRetry(() => renameSync(join(stagingDir, entry), join(targetDir, entry)))
    }
    writeFileSync(
      join(targetDir, MIGRATION_MARKER),
      JSON.stringify({ migratedAt: new Date().toISOString(), from: sourceDir }, null, 2),
      'utf-8'
    )
    rmSync(stagingDir, { recursive: true, force: true })

    let oldRemoved = false
    let removeWarning = ''
    if (failedDirs.length > 0) {
      // 非核心目录没拷全时绝不删旧目录，避免丢日志/报告/留档
      removeWarning = `（${failedDirs.join('、')} 未能复制，已保留旧目录，可稍后手动清理）`
    } else {
      try {
        rmSync(sourceDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 })
        oldRemoved = !existsSync(sourceDir)
        if (!oldRemoved) removeWarning = '（旧数据目录仍被占用，可稍后手动删除）'
      } catch {
        removeWarning = '（旧数据目录删除失败，可稍后手动删除）'
      }
    }
    return {
      status: 'migrated',
      message: `已迁移到安装目录${removeWarning}`,
      from: sourceDir,
      to: targetDir,
      oldRemoved,
      skippedDirs: failedDirs.length > 0 ? failedDirs : undefined
    }
  } catch (error) {
    // 回滚：清掉 staging 与本次可能搬入目标的核心项，绝不动源目录
    try {
      rmSync(stagingDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
    removeCoreData(targetDir)
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
      from: sourceDir,
      to: targetDir
    }
  }
}

/** 估算旧目录核心数据体积，用于迁移确认框文案 */
export function coreDataSize(dir: string): number {
  let total = 0
  for (const name of [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, 'config.json']) {
    try {
      total += statSync(join(dir, name)).size
    } catch {
      // ignore
    }
  }
  for (const name of CORE_DIRS) {
    try {
      total += directorySize(join(dir, name))
    } catch {
      // ignore
    }
  }
  return total
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}