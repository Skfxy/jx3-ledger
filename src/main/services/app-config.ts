import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import type { AppConfig, ConfigSummary, GameDir, SaveGameDirError } from '@shared/types'

/**
 * 用户配置（config.json）的读写层。
 *
 * 设计约束：
 * - 函数首参一律是 baseDir（= userData），不依赖 electron，单测直接给临时目录即可跑
 * - 读：缺失、损坏、结构不符一律降级成空配置，绝不抛错到界面，也绝不覆盖原文件
 * - 写：临时文件 + rename 原子落盘，避免写到一半断电留下半个 JSON
 */

export const CONFIG_FILE_NAME = 'config.json'

/** 当前配置结构版本；读取时接受任意版本，写回一律写这个值 */
export const CONFIG_VERSION = 1

/** 用户没命名时的默认标签 */
export const DEFAULT_GAME_DIR_LABEL = '正式服'

export function configFilePath(baseDir: string): string {
  return join(baseDir, CONFIG_FILE_NAME)
}

function emptyConfig(): AppConfig {
  return { version: CONFIG_VERSION, gameDirs: [] }
}

/** 去重键：Windows 路径大小写不敏感、结尾分隔符不影响指向 */
function dedupeKey(root: string): string {
  return normalize(root).replace(/[\\/]+$/, '').toLowerCase()
}

function normalizeDir(raw: unknown, index: number): GameDir | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>

  const root = typeof record.root === 'string' ? record.root.trim() : ''
  if (root.length === 0) return null

  const label =
    typeof record.label === 'string' && record.label.trim().length > 0
      ? record.label.trim()
      : DEFAULT_GAME_DIR_LABEL
  const dataDir =
    typeof record.dataDir === 'string' && record.dataDir.trim().length > 0
      ? record.dataDir.trim()
      : undefined
  const id =
    typeof record.id === 'string' && record.id.trim().length > 0
      ? record.id.trim()
      : `game-dir-${index + 1}`
  const checkedAt = typeof record.checkedAt === 'string' ? record.checkedAt : undefined

  return {
    id,
    root,
    dataDir,
    label,
    // S1 只认"用户配过"，valid 的语义到 E01-S2 才收紧为五项校验结果
    valid: record.valid !== false,
    checkedAt
  }
}

/** 把任意来源的对象收敛成合法配置：丢弃坏条目、按 root 去重 */
export function normalizeConfig(parsed: unknown): AppConfig {
  if (typeof parsed !== 'object' || parsed === null) return emptyConfig()

  const dirsRaw = (parsed as Record<string, unknown>).gameDirs
  if (!Array.isArray(dirsRaw)) return emptyConfig()

  const dirs: GameDir[] = []
  const seen = new Set<string>()
  for (const item of dirsRaw) {
    const dir = normalizeDir(item, dirs.length)
    if (!dir) continue
    const key = dedupeKey(dir.root)
    if (seen.has(key)) continue
    seen.add(key)
    dirs.push(dir)
  }

  return { version: CONFIG_VERSION, gameDirs: dirs }
}

export function readConfig(baseDir: string): AppConfig {
  const file = configFilePath(baseDir)
  if (!existsSync(file)) return emptyConfig()

  let raw: string
  try {
    raw = readFileSync(file, 'utf-8')
  } catch (error) {
    console.warn('[config] 读取失败，按未配置处理:', file, error)
    return emptyConfig()
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    // 原文件保留不动：用户的配置可能只是被编辑器写坏了，下次启动他自己能修
    console.warn('[config] 解析失败，按未配置处理:', file, error)
    return emptyConfig()
  }

  return normalizeConfig(parsed)
}

/**
 * 覆盖写之前先给"读不出来的旧文件"留一份。
 * 用户手改过的 config.json 可能只是语法坏了，不该被一次保存直接抹掉。
 */
function backupUnreadable(file: string): void {
  if (!existsSync(file)) return
  try {
    JSON.parse(readFileSync(file, 'utf-8'))
  } catch {
    try {
      renameSync(file, `${file}.bak`)
    } catch (error) {
      console.warn('[config] 备份损坏的配置文件失败:', error)
    }
  }
}

export function writeConfig(baseDir: string, config: AppConfig): void {
  const file = configFilePath(baseDir)
  mkdirSync(baseDir, { recursive: true })
  backupUnreadable(file)
  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, 'utf-8')
  renameSync(temp, file)
}

export type GameDirWriteResult =
  | { ok: true; config: AppConfig }
  | { ok: false; error: SaveGameDirError }

/**
 * 追加一个游戏目录。
 * 这里只做"能不能存"的判断（非空、绝对路径、不重复）；
 * 目录内容由 `game-dir.ts` 的检查器给出 dataDir 与 valid，本模块不自己猜。
 */
export function addGameDir(
  baseDir: string,
  input: { root: string; label?: string; dataDir?: string; valid?: boolean }
): GameDirWriteResult {
  const root = input.root.trim()
  if (root.length === 0) return { ok: false, error: 'INVALID_ARGUMENT' }
  if (!isAbsolute(root)) return { ok: false, error: 'NOT_ABSOLUTE_PATH' }

  const config = readConfig(baseDir)
  const key = dedupeKey(root)
  if (config.gameDirs.some((dir) => dedupeKey(dir.root) === key)) {
    return { ok: false, error: 'DUPLICATE_ROOT' }
  }

  const label =
    typeof input.label === 'string' && input.label.trim().length > 0
      ? input.label.trim()
      : DEFAULT_GAME_DIR_LABEL

  const dir: GameDir = {
    id: randomUUID(),
    root,
    dataDir: input.dataDir,
    label,
    // valid 从 E01-S2 起表示"五项校验全过"；软性项没过也允许保存，只是标待诊断
    valid: input.valid ?? true,
    checkedAt: new Date().toISOString()
  }
  const next: AppConfig = { version: CONFIG_VERSION, gameDirs: [...config.gameDirs, dir] }

  try {
    writeConfig(baseDir, next)
  } catch (error) {
    console.warn('[config] 写入失败:', error)
    return { ok: false, error: 'WRITE_FAILED' }
  }

  return { ok: true, config: next }
}

export function isConfigured(config: AppConfig): boolean {
  return config.gameDirs.length > 0
}

/**
 * 改一个已存在的目录：可只改标签，也可换路径。
 * 换路径时必须由调用方带上新的 dataDir / valid（检查器算出来的），本模块不猜。
 */
export function updateGameDir(
  baseDir: string,
  id: string,
  patch: { root?: string; label?: string; dataDir?: string; valid?: boolean }
): GameDirWriteResult {
  const config = readConfig(baseDir)
  const index = config.gameDirs.findIndex((dir) => dir.id === id)
  if (index === -1) return { ok: false, error: 'NOT_FOUND' }

  const current = config.gameDirs[index]
  const root = patch.root === undefined ? current.root : patch.root.trim()
  if (root.length === 0) return { ok: false, error: 'INVALID_ARGUMENT' }
  if (!isAbsolute(root)) return { ok: false, error: 'NOT_ABSOLUTE_PATH' }

  const key = dedupeKey(root)
  const duplicated = config.gameDirs.some((dir) => dir.id !== id && dedupeKey(dir.root) === key)
  if (duplicated) return { ok: false, error: 'DUPLICATE_ROOT' }

  const rootChanged = key !== dedupeKey(current.root)
  const label = patch.label?.trim() ?? current.label

  const updated: GameDir = {
    ...current,
    root,
    label: label.length > 0 ? label : current.label,
    // 换了路径，旧的定位与结论就作废，等调用方带回新的
    dataDir: patch.dataDir ?? (rootChanged ? undefined : current.dataDir),
    valid: patch.valid ?? (rootChanged ? false : current.valid),
    checkedAt: rootChanged ? new Date().toISOString() : current.checkedAt
  }

  const dirs = [...config.gameDirs]
  dirs[index] = updated
  const next: AppConfig = { version: CONFIG_VERSION, gameDirs: dirs }

  try {
    writeConfig(baseDir, next)
  } catch (error) {
    console.warn('[config] 写入失败:', error)
    return { ok: false, error: 'WRITE_FAILED' }
  }
  return { ok: true, config: next }
}

/** 删一个目录。只动配置，历史账本一行不碰 */
export function removeGameDir(baseDir: string, id: string): GameDirWriteResult {
  const config = readConfig(baseDir)
  const dirs = config.gameDirs.filter((dir) => dir.id !== id)
  if (dirs.length === config.gameDirs.length) return { ok: false, error: 'NOT_FOUND' }

  const next: AppConfig = { version: CONFIG_VERSION, gameDirs: dirs }
  try {
    writeConfig(baseDir, next)
  } catch (error) {
    console.warn('[config] 写入失败:', error)
    return { ok: false, error: 'WRITE_FAILED' }
  }
  return { ok: true, config: next }
}

/** 采集层状态：S1 阶段只有"未配置"和"待机"，watcher 接入后才会出现 watching */
export function summarize(config: AppConfig): ConfigSummary {
  const configured = isConfigured(config)
  return {
    configured,
    gameDirs: config.gameDirs,
    collectorState: configured ? 'idle' : 'unconfigured'
  }
}

export function readConfigSummary(baseDir: string): ConfigSummary {
  return summarize(readConfig(baseDir))
}
