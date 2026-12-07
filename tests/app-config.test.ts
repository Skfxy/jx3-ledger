import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  addGameDir,
  configFilePath,
  isConfigured,
  normalizeConfig,
  readConfig,
  readConfigSummary,
  removeGameDir,
  summarize,
  updateGameDir,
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

    expect(config.gameDirs).toHaveLength(0)
    expect(existsSync(configFilePath(dir))).toBe(false)
    expect(isConfigured(config)).toBe(false)
    expect(readConfigSummary(dir).collectorState).toBe('unconfigured')
  })

  it('JSON 损坏时降级为空配置，原文件原样保留', () => {
    const dir = makeTempDir()
    const file = configFilePath(dir)
    writeFileSync(file, '{ "gameDirs": [ 坏掉的', 'utf-8')

    const config = readConfig(dir)

    expect(config.gameDirs).toHaveLength(0)
    expect(readFileSync(file, 'utf-8')).toBe('{ "gameDirs": [ 坏掉的')
  })

  it('gameDirs 不是数组时同样降级，不抛错', () => {
    expect(normalizeConfig({ gameDirs: 'oops' }).gameDirs).toHaveLength(0)
    expect(normalizeConfig(null).gameDirs).toHaveLength(0)
  })

  it('丢弃缺 root 的条目，并按 root 去重', () => {
    const config = normalizeConfig({
      version: 1,
      gameDirs: [
        { id: 'a', root: 'D:\\游戏\\剑网3', label: '正式服', valid: true },
        { id: 'b', root: 'D:/游戏/剑网3/', label: '重复' },
        { id: 'c', root: '   ', label: '空路径' },
        { root: 'D:\\怀旧服\\剑网3' }
      ]
    })

    expect(config.gameDirs).toHaveLength(2)
    expect(config.gameDirs[1]?.label).toBe('正式服')
  })
})

describe('config.json 写入', () => {
  it('保存合法目录后可原样读回，摘要标记为已配置', () => {
    const dir = makeTempDir()

    const saved = addGameDir(dir, { root: 'D:\\游戏\\剑网3', label: '正式服' })
    expect(saved.ok).toBe(true)

    const reloaded = readConfig(dir)
    expect(reloaded.gameDirs).toHaveLength(1)
    expect(reloaded.gameDirs[0]?.root).toBe('D:\\游戏\\剑网3')
    expect(reloaded.gameDirs[0]?.label).toBe('正式服')
    expect(reloaded.gameDirs[0]?.valid).toBe(true)
    expect(isConfigured(reloaded)).toBe(true)
    expect(summarize(reloaded).collectorState).toBe('idle')

    // 落盘是 JSON，不是 JS 字面量
    expect(() => JSON.parse(readFileSync(configFilePath(dir), 'utf-8'))).not.toThrow()
  })

  it('重复目录被拒绝，且不改动已有配置', () => {
    const dir = makeTempDir()
    addGameDir(dir, { root: 'D:\\游戏\\剑网3' })

    const again = addGameDir(dir, { root: 'd:/游戏/剑网3' })

    expect(again).toEqual({ ok: false, error: 'DUPLICATE_ROOT' })
    expect(readConfig(dir).gameDirs).toHaveLength(1)
  })

  it('相对路径与空路径被拒绝', () => {
    const dir = makeTempDir()

    expect(addGameDir(dir, { root: '游戏\\剑网3' })).toEqual({
      ok: false,
      error: 'NOT_ABSOLUTE_PATH'
    })
    expect(addGameDir(dir, { root: '   ' })).toEqual({ ok: false, error: 'INVALID_ARGUMENT' })
    expect(existsSync(configFilePath(dir))).toBe(false)
  })

  it('没给标签时用默认标签', () => {
    const dir = makeTempDir()
    addGameDir(dir, { root: 'D:\\游戏\\剑网3' })

    expect(readConfig(dir).gameDirs[0]?.label).toBe('正式服')
  })

  it('writeConfig 覆盖写入后旧条目不残留', () => {
    const dir = makeTempDir()
    writeConfig(dir, { version: 1, gameDirs: [] })

    expect(readConfig(dir).gameDirs).toHaveLength(0)
  })

  it('保存时先备份读不出来的旧配置，不静默覆盖', () => {
    const dir = makeTempDir()
    const file = configFilePath(dir)
    writeFileSync(file, '{ 坏掉了', 'utf-8')

    const saved = addGameDir(dir, { root: 'D:\\游戏\\剑网3' })

    expect(saved.ok).toBe(true)
    expect(readFileSync(`${file}.bak`, 'utf-8')).toBe('{ 坏掉了')
    expect(readConfig(dir).gameDirs).toHaveLength(1)
  })
})

describe('config.json 修改与删除', () => {
  function seed(dir: string, label = '正式服', dataDir = 'D:\\游戏\\剑网3\\MY#DATA'): string {
    const saved = addGameDir(dir, { root: 'D:\\游戏\\剑网3', label, dataDir, valid: true })
    return saved.ok ? saved.config.gameDirs[0].id : ''
  }

  it('只改标签时保留路径、定位与校验结论', () => {
    const dir = makeTempDir()
    const id = seed(dir)

    const updated = updateGameDir(dir, id, { label: '怀旧服' })

    expect(updated.ok).toBe(true)
    const saved = readConfig(dir).gameDirs[0]
    expect(saved.label).toBe('怀旧服')
    expect(saved.root).toBe('D:\\游戏\\剑网3')
    expect(saved.dataDir).toBe('D:\\游戏\\剑网3\\MY#DATA')
    expect(saved.valid).toBe(true)
  })

  it('换路径时带上新结论就落新结论', () => {
    const dir = makeTempDir()
    const id = seed(dir)

    updateGameDir(dir, id, { root: 'D:\\怀旧服\\剑网3', dataDir: 'D:\\怀旧服\\剑网3\\MY#DATA', valid: false })

    const saved = readConfig(dir).gameDirs[0]
    expect(saved.root).toBe('D:\\怀旧服\\剑网3')
    expect(saved.dataDir).toBe('D:\\怀旧服\\剑网3\\MY#DATA')
    expect(saved.valid).toBe(false)
  })

  it('换路径但没带结论时，旧定位作废并降级为待诊断', () => {
    const dir = makeTempDir()
    const id = seed(dir)

    updateGameDir(dir, id, { root: 'D:\\另一个\\剑网3' })

    const saved = readConfig(dir).gameDirs[0]
    expect(saved.root).toBe('D:\\另一个\\剑网3')
    expect(saved.dataDir).toBeUndefined()
    expect(saved.valid).toBe(false)
  })

  it('改成另一个已存在的目录被拒绝，配置不变', () => {
    const dir = makeTempDir()
    const firstId = seed(dir)
    addGameDir(dir, { root: 'D:\\怀旧服\\剑网3' })

    const result = updateGameDir(dir, firstId, { root: 'D:\\怀旧服\\剑网3' })

    expect(result).toEqual({ ok: false, error: 'DUPLICATE_ROOT' })
    expect(readConfig(dir).gameDirs).toHaveLength(2)
    expect(readConfig(dir).gameDirs[0].root).toBe('D:\\游戏\\剑网3')
  })

  it('改不存在的目录返回 NOT_FOUND', () => {
    const dir = makeTempDir()
    seed(dir)

    expect(updateGameDir(dir, 'no-such-id', { label: 'x' })).toEqual({
      ok: false,
      error: 'NOT_FOUND'
    })
  })

  it('删除只摘掉一条，删光后回到未配置', () => {
    const dir = makeTempDir()
    const id = seed(dir)
    addGameDir(dir, { root: 'D:\\怀旧服\\剑网3' })

    const removed = removeGameDir(dir, id)

    expect(removed.ok).toBe(true)
    expect(readConfig(dir).gameDirs).toHaveLength(1)
    expect(readConfigSummary(dir).configured).toBe(true)

    const lastId = readConfig(dir).gameDirs[0].id
    removeGameDir(dir, lastId)

    expect(readConfig(dir).gameDirs).toHaveLength(0)
    expect(readConfigSummary(dir).configured).toBe(false)
    expect(readConfigSummary(dir).collectorState).toBe('unconfigured')
  })

  it('删不存在的目录返回 NOT_FOUND', () => {
    const dir = makeTempDir()

    expect(removeGameDir(dir, 'no-such-id')).toEqual({ ok: false, error: 'NOT_FOUND' })
  })
})
