import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 错误日志（E01 补充需求）。
 *
 * 用户报"点了没反应/报错"时，最省事的办法是：程序自己把现场写进文件、把路径摆到界面上，
 * 用户把文件发过来，而不是靠来回问。所以日志只记**错误**，不记流水账——流水账在 console，
 * 真正要复盘的东西才值得落到磁盘。
 *
 * 落点：`%APPDATA%\jx3-ledger\logs\error-YYYY-MM-DD.log`，按天分文件，保留 14 天。
 */

const RETENTION_DAYS = 14

export interface LogFileInfo {
  name: string
  path: string
  size: number
  mtimeMs: number
}

let logBaseDir: string | null = null

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function dayStamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function timeStamp(date: Date): string {
  return (
    `${dayStamp(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${String(date.getMilliseconds()).padStart(3, '0')}`
  )
}

/** 初始化：建目录并清掉过期文件。重复调用安全 */
export function initLogger(baseDir: string): void {
  logBaseDir = baseDir
  const dir = join(baseDir, 'logs')
  mkdirSync(dir, { recursive: true })
  pruneOldLogs(dir, Date.now())
}

export function getLogDir(): string | null {
  return logBaseDir ? join(logBaseDir, 'logs') : null
}

/** 仅供测试：把模块状态清回"未初始化"，避免用例之间互相污染 */
export function resetLogger(): void {
  logBaseDir = null
}

function describe(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: error.stack }
  }
  if (typeof error === 'string') return { message: error }
  try {
    return { message: JSON.stringify(error) }
  } catch {
    return { message: String(error) }
  }
}

/**
 * 写一条错误日志，返回文件路径（给界面展示）。
 * 日志本身失败绝不向上抛——记日志把主流程搞崩是最糟的设计。
 */
export function logError(
  scope: string,
  error: unknown,
  extra?: Record<string, unknown>
): string | null {
  const dir = getLogDir()
  if (!dir) {
    console.error(`[logger] 未初始化，丢弃日志（${scope}）`, error)
    return null
  }

  const now = new Date()
  const path = join(dir, `error-${dayStamp(now)}.log`)
  const { message, stack } = describe(error)

  const lines = [`[${timeStamp(now)}] [${scope}] ${message}`]
  if (stack) lines.push(stack)
  if (extra && Object.keys(extra).length > 0) {
    lines.push(`extra: ${safeJson(extra)}`)
  }
  lines.push('-'.repeat(72), '')

  try {
    appendFileSync(path, `${lines.join('\n')}\n`, 'utf-8')
    return path
  } catch (writeError) {
    console.error('[logger] 写日志失败', writeError)
    return null
  }
}

/** 最近若干个日志文件，新的在前；设置页用它列"最近错误" */
export function listLogs(count = 5): LogFileInfo[] {
  const dir = getLogDir()
  if (!dir) return []
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.log'))
      .map((name) => {
        const path = join(dir, name)
        const info = statSync(path)
        return { name, path, size: info.size, mtimeMs: info.mtimeMs }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, count)
  } catch {
    return []
  }
}

function pruneOldLogs(dir: string, now: number): void {
  const deadline = now - RETENTION_DAYS * 24 * 60 * 60 * 1000
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.log')) continue
      const path = join(dir, name)
      try {
        if (statSync(path).mtimeMs < deadline) rmSync(path, { force: true })
      } catch {
        // 单个文件删不掉不影响启动
      }
    }
  } catch {
    // 目录读不了就跳过清理
  }
}

function safeJson(value: Record<string, unknown>): string {
  try {
    return JSON.stringify(value)
  } catch {
    return '[无法序列化]'
  }
}
