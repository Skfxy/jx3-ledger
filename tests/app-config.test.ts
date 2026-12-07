import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  clearGameDir,
  configFilePath,
  isConfigured,
  normalizeConfig,
  readConfig,
  readConfigSummary,
  setGameDir,
  summarize,
  writeConfig
} from '@main/services/app-config'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-config-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('config.json 读取', () => {
  it('文件不存在时按未配置处理，且不创建文件', () => {
    const dir = makeTempDir()

    const config = readConfig(dir)

    expect(config.gameDir).toBeNull()
    expect(existsSync(configFilePath(dir))).toBe(false)
    expect(isConfigured(config)).toBe(false)
    expect(readConfigSummary(dir).collectorState).toBe('unconfigured')
  })

  it('JSON 损坏时降级为空配置，原文件原样保留', () => {
    const dir = makeTempDir()
    const file = configFilePath(dir)
    writeFileSync(file, '{ "gameDir": { 坏掉的', 'utf-8')

    const config = readConfig(dir)

    expect(config.gameDir).toBeNull()
    expect(readFileSync(file, 'utf-8')).toBe('{ "gameDir": { 坏掉的')
  })

  it('缺口 root 的配置视为未配置，不抛错', () => {
    expect(normalizeConfig({ gameDir: { root: '   ' } }).gameDir).toBeNull()
    expect(normalizeConfig(null).gameDir).toBeNull()
    expect(normalizeConfig({ gameDir: 'oops' }).gameDir).toBeNull()
  })

  it('兼容 1.x 的 gameDirs 数组：只取第一条，其余丢弃', () => {
    const dir = makeTempDir()
    writeFileSync(
      configFilePath(dir),
      JSON.stringify({
        version: 1,
        gameDirs: [
          { id: 'a', root: 'D:\\游戏\\剑网3', label: '正式服', valid: true },
          { id: 'b', root: 'D:\\怀旧服\\剑网3', label: '怀旧服' }
        ]
      }),
      'utf-8'
    )

    const config = readConfig(dir)

    expect(config.gameDir?.root).toBe('D:\\游戏\\剑网3')
    expect(config.version).toBe(2)
  })
})

describe('config.json 写入', () => {
  it('保存后可原样读回，摘要标记为已配置', () => {
    const dir = makeTempDir()

    const saved = setGameDir(dir, {
      root: 'D:\\游戏\\剑网3',
      label: '正式服',
      dataDir: 'D:\\游戏\\剑网3\\bin\\zhcn_hd\\interface\\MY#DATA',
      valid: true
    })
    expect(saved.ok).toBe(true)

    const reloaded = readConfig(dir)
    expect(reloaded.gameDir?.root).toBe('D:\\游戏\\剑网3')
    expect(reloaded.gameDir?.label).toBe('正式服')
    expect(reloaded.gameDir?.valid).toBe(true)
    expect(isConfigured(reloaded)).toBe(true)
    expect(summarize(reloaded).collectorState).toBe('idle')
    expect(summarize(reloaded).missing).toBe(false)

    // 落盘是 JSON，不是 JS 字面量
    expect(() => JSON.parse(readFileSync(configFilePath(dir), 'utf-8'))).not.toThrow()
  })

  it('再保存一次就是覆盖：只剩一条，id 不变', () => {
    const dir = makeTempDir()
    const first = setGameDir(dir, { root: 'D:\\游戏\\剑网3', valid: true })
    const firstId = first.ok ? first.config.gameDir?.id : undefined

    setGameDir(dir, { root: 'E:\\剑网3\\无界', label: '无界', valid: true })

    const config = readConfig(dir)
    expect(config.gameDir?.root).toBe('E:\\剑网3\\无界')
    expect(config.gameDir?.label).toBe('无界')
    expect(config.gameDir?.id).toBe(firstId)
  })

  it('相对路径与空路径被拒绝，且不落盘', () => {
    const dir = makeTempDir()

    expect(setGameDir(dir, { root: '游戏\\剑网3' })).toEqual({
      ok: false,
      error: 'NOT_ABSOLUTE_PATH'
    })
    expect(setGameDir(dir, { root: '   ' })).toEqual({ ok: false, error: 'INVALID_ARGUMENT' })
    expect(existsSync(configFilePath(dir))).toBe(false)
  })

  it('没给标签时用默认标签', () => {
    const dir = makeTempDir()
    setGameDir(dir, { root: 'D:\\游戏\\剑网3' })

    expect(readConfig(dir).gameDir?.label).toBe('正式服')
  })

  it('没带结论时按"待诊断"落盘', () => {
    const dir = makeTempDir()
    setGameDir(dir, { root: 'D:\\游戏\\剑网3' })

    expect(readConfig(dir).gameDir?.valid).toBe(false)
  })

  it('writeConfig 覆盖写入后旧条目不残留', () => {
    const dir = makeTempDir()
    writeConfig(dir, { version: 2, gameDir: null })

    expect(readConfig(dir).gameDir).toBeNull()
  })

  it('保存时先备份读不出来的旧配置，不静默覆盖', () => {
    const dir = makeTempDir()
    const file = configFilePath(dir)
    writeFileSync(file, '{ 坏掉了', 'utf-8')

    const saved = setGameDir(dir, { root: 'D:\\游戏\\剑网3' })

    expect(saved.ok).toBe(true)
    expect(readFileSync(`${file}.bak`, 'utf-8')).toBe('{ 坏掉了')
    expect(readConfig(dir).gameDir?.root).toBe('D:\\游戏\\剑网3')
  })
})

describe('清除配置', () => {
  it('清除后回到未配置，历史数据不受影响（本层不碰数据库）', () => {
    const dir = makeTempDir()
    setGameDir(dir, { root: 'D:\\游戏\\剑网3', valid: true })

    const cleared = clearGameDir(dir)

    expect(cleared.ok).toBe(true)
    expect(readConfig(dir).gameDir).toBeNull()
    expect(readConfigSummary(dir).configured).toBe(false)
    expect(readConfigSummary(dir).collectorState).toBe('unconfigured')
  })
})

describe('目录失效标记', () => {
  it('配置在、复检说不在了 → missing 为真，但 configured 不变', () => {
    const dir = makeTempDir()
    setGameDir(dir, { root: 'D:\\游戏\\剑网3', valid: true })
    const config = readConfig(dir)

    const summary = summarize(config, true)

    expect(summary.missing).toBe(true)
    expect(summary.configured).toBe(true)
  })

  it('未配置时复检结果一律忽略，不会凭空冒出示警', () => {
    const summary = summarize({ version: 2, gameDir: null }, true)

    expect(summary.missing).toBe(false)
    expect(summary.configured).toBe(false)
  })
})
