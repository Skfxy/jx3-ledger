import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getLogDir, initLogger, listLogs, logError, resetLogger } from '@main/services/logger'

/**
 * 日志是"用户把文件发给我"的唯一凭据，所以要保证：
 * 一定写得进去、内容够定位、没初始化时不许把主流程带崩。
 */

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-log-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  resetLogger()
})

afterEach(() => {
  resetLogger()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('错误日志', () => {
  it('写入当天文件，包含位置、消息、堆栈与附加信息', () => {
    const base = tempDir()
    initLogger(base)
    const error = new Error('保存配置失败')
    error.stack = 'Error: 保存配置失败\n    at somewhere'

    const path = logError('config-save', error, { root: 'D:\\游戏' })

    expect(path).not.toBeNull()
    expect(existsSync(path!)).toBe(true)
    const text = readFileSync(path!, 'utf-8')
    expect(text).toContain('[config-save]')
    expect(text).toContain('保存配置失败')
    expect(text).toContain('at somewhere')
    expect(text).toContain('"root":"D:\\\\游戏"')
  })

  it('非 Error 对象也能记：字符串与普通对象都不许抛', () => {
    const base = tempDir()
    initLogger(base)

    const first = logError('renderer-message', '字符串错误')
    const second = logError('object', { code: 42 })

    expect(readFileSync(first!, 'utf-8')).toContain('字符串错误')
    expect(readFileSync(second!, 'utf-8')).toContain('"code":42')
  })

  it('未初始化时返回 null，不抛异常', () => {
    expect(logError('anywhere', new Error('x'))).toBeNull()
  })

  it('listLogs 新的在前，返回文件名与大小', () => {
    const base = tempDir()
    initLogger(base)
    logError('a', new Error('first'))

    const files = listLogs()

    expect(files).toHaveLength(1)
    expect(files[0]?.name).toMatch(/^error-\d{4}-\d{2}-\d{2}\.log$/)
    expect(files[0]?.size).toBeGreaterThan(0)
  })

  it('初始化时清掉 14 天前的旧日志，保留新的', () => {
    const base = tempDir()
    initLogger(base)
    const logDir = getLogDir()!
    const oldFile = join(logDir, 'error-2020-01-01.log')
    const freshFile = join(logDir, 'error-2026-12-01.log')
    writeFileSync(oldFile, 'old')
    writeFileSync(freshFile, 'fresh')
    const longAgo = new Date('2020-01-02T00:00:00Z').getTime() / 1000
    utimesSync(oldFile, longAgo, longAgo)

    initLogger(base)

    expect(existsSync(oldFile)).toBe(false)
    expect(existsSync(freshFile)).toBe(true)
  })
})
