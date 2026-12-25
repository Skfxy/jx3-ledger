import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type {
  AppConfig,
  ConfigSummary,
  FloatBallConfig,
  GameDir,
  SaveGameDirError,
  UiConfig
} from '@shared/types'

/**
 * 用户配置（config.json）的读写层。
 *
 * 设计约束：
 * - **只支持一个游戏目录**：正式服（旗舰 / 无界），不含怀旧服。多客户端是明确不做的（见 doc/architecture.md §0.4）
 * - 函数首参一律是 baseDir（= userData），不依赖 electron，单测直接给临时目录即可跑
 * - 读：缺失、损坏、结构不符一律降级成空配置，绝不抛错到界面，也绝不覆盖原文件
 * - 写：临时文件 + rename 原子落盘，避免写到一半断电留下半个 JSON
 */

export const CONFIG_FILE_NAME = 'config.json'

/** 配置结构版本：2 起改为单目录；读取时兼容 1（gameDirs 数组） */
export const CONFIG_VERSION = 2

/** 用户没命名时的默认标签 */
export const DEFAULT_GAME_DIR_LABEL = '正式服'

export function configFilePath(baseDir: string): string {
  return join(baseDir, CONFIG_FILE_NAME)
}

function emptyConfig(): AppConfig {
  return { version: CONFIG_VERSION, gameDir: null }
}

/** 界面设置：只认认识的字段，类型不对就当没设置过 */
function normalizeUi(raw: unknown): UiConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  const ball = record.floatBall
  if (typeof ball !== 'object' || ball === null) return undefined

  const value = ball as Record<string, unknown>
  const floatBall: FloatBallConfig = { enabled: value.enabled === true }
  // 位置只在是有限数时保留；坏值交给主进程按默认位置算，不让球跑到 (NaN, NaN)
  if (typeof value.x === 'number' && Number.isFinite(value.x)) floatBall.x = value.x
  if (typeof value.y === 'number' && Number.isFinite(value.y)) floatBall.y = value.y
  return { floatBall }
}

function normalizeDir(raw: unknown): GameDir | null {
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
      : 'game-dir-1'
  const checkedAt = typeof record.checkedAt === 'string' ? record.checkedAt : undefined

  return {
    id,
    root,
    dataDir,
    label,
    // valid 表示"目录校验全过"；只有提醒项未过也允许保存，界面显示「已配置（有提醒）」
    valid: record.valid !== false,
    checkedAt
  }
}

/**
 * 把任意来源的对象收敛成合法配置。
 * 兼容 1.x 的 `gameDirs` 数组：只取第一条，其余丢弃——单目录是产品约束，不是故障。
 */
export function normalizeConfig(parsed: unknown): AppConfig {
  if (typeof parsed !== 'object' || parsed === null) return emptyConfig()
  const record = parsed as Record<string, unknown>
  const ui = normalizeUi(record.ui)

  const single = normalizeDir(record.gameDir)
  if (single) return { version: CONFIG_VERSION, gameDir: single, ui }

  const legacy = record.gameDirs
  if (Array.isArray(legacy)) {
    for (const item of legacy) {
      const dir = normalizeDir(item)
      if (dir) return { version: CONFIG_VERSION, gameDir: dir, ui }
    }
  }

  return { version: CONFIG_VERSION, gameDir: null, ui }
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
 * 设置游戏目录（新增即覆盖，单目录不需要"改/加"两条路）。
 * 这里只做"能不能存"的判断（非空、绝对路径）；
 * 目录内容由 `game-dir.ts` 的检查器给出 dataDir 与 valid，本模块不自己猜。
 */
export function setGameDir(
  baseDir: string,
  input: { root: string; label?: string; dataDir?: string; valid?: boolean }
): GameDirWriteResult {
  const root = input.root.trim()
  if (root.length === 0) return { ok: false, error: 'INVALID_ARGUMENT' }
  if (!isAbsolute(root)) return { ok: false, error: 'NOT_ABSOLUTE_PATH' }

  const current = readConfig(baseDir)
  const label =
    typeof input.label === 'string' && input.label.trim().length > 0
      ? input.label.trim()
      : (current.gameDir?.label ?? DEFAULT_GAME_DIR_LABEL)

  const dir: GameDir = {
    // 覆盖时保住 id：将来有东西引用它（备份、日志）不会因为改路径断链
    id: current.gameDir?.id ?? randomUUID(),
    root,
    dataDir: input.dataDir,
    label,
    valid: input.valid ?? false,
    checkedAt: new Date().toISOString()
  }
  // 展开现有配置：`ui` 这些跟游戏目录无关的设置不能被一次保存顺手抹掉
  const next: AppConfig = { ...current, version: CONFIG_VERSION, gameDir: dir }

  try {
    writeConfig(baseDir, next)
  } catch (error) {
    console.warn('[config] 写入失败:', error)
    return { ok: false, error: 'WRITE_FAILED' }
  }

  return { ok: true, config: next }
}

/** 清空游戏目录配置。只动配置，历史账本一行不碰，界面设置也留着 */
export function clearGameDir(baseDir: string): GameDirWriteResult {
  const current = readConfig(baseDir)
  const next: AppConfig = { ...current, version: CONFIG_VERSION, gameDir: null }
  try {
    writeConfig(baseDir, next)
  } catch (error) {
    console.warn('[config] 写入失败:', error)
    return { ok: false, error: 'WRITE_FAILED' }
  }
  return { ok: true, config: next }
}

/** 读悬浮球设置；没配过就是"关闭 + 位置未定" */
export function readFloatBall(baseDir: string): FloatBallConfig {
  return readConfig(baseDir).ui?.floatBall ?? { enabled: false }
}

/** 只改悬浮球这一段，其余设置原样保留 */
export function writeFloatBall(baseDir: string, next: FloatBallConfig): FloatBallConfig {
  const config = readConfig(baseDir)
  const merged: AppConfig = { ...config, ui: { ...config.ui, floatBall: next } }
  writeConfig(baseDir, merged)
  return next
}

export function isConfigured(config: AppConfig): boolean {
  return config.gameDir !== null
}

/**
 * 采集层状态：watcher 接入前只有"未配置"和"待机"。
 * `missing` 由调用方 stat 后传入——本模块不碰文件系统之外的事，也不做目录遍历。
 */
export function summarize(config: AppConfig, missing = false): ConfigSummary {
  const configured = isConfigured(config)
  return {
    configured,
    gameDir: config.gameDir,
    collectorState: configured ? 'idle' : 'unconfigured',
    missing: configured && missing
  }
}

export function readConfigSummary(baseDir: string): ConfigSummary {
  return summarize(readConfig(baseDir))
}
