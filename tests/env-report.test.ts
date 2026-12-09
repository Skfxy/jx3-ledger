import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildEnvReport, saveEnvReport } from '@main/services/env-report'

/**
 * 报告生成是"用户在真机上点一次、把结果发回来"的功能，
 * 所以测试重点不是排版，而是：五类信息都得有内容、缺数据不许抛错、绝不写游戏目录。
 */

const made: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-env-'))
  made.push(dir)
  return dir
}

afterEach(() => {
  while (made.length > 0) {
    const dir = made.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

/** 只用 ASCII 写样本，避免测试里还要编码 GBK */
const LUA = `return {
  GKP_DATA = 1,
  ["records"] = {
    [1] = { ["itemName"] = "x", ["price"] = 3000 },
  },
}`

interface Tree {
  root: string
  dataDir: string
  character: string
}

function makeTree(): Tree {
  const root = tempDir()
  const character = '双梦@测试角色'
  const dataDir = join(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
  const gkpDir = join(dataDir, character, 'userdata', 'gkp')
  mkdirSync(join(dataDir, character, 'userdata', 'chat_log'), { recursive: true })
  mkdirSync(gkpDir, { recursive: true })
  writeFileSync(join(gkpDir, 'current.gkp.jx3dat'), LUA)
  writeFileSync(join(gkpDir, '2026-12-06-21-30.gkp.jx3dat'), LUA)
  return { root, dataDir, character }
}

function fixedNow(): Date {
  return new Date('2026-12-07T14:00:00+08:00')
}

describe('环境检测报告', () => {
  it('五类信息都有内容，六项未知都有落点', async () => {
    const { root, dataDir, character } = makeTree()

    const report = await buildEnvReport({
      root,
      dataDir,
      appVersion: '0.1.0',
      now: fixedNow(),
      sampleWindowMs: 0
    })

    const text = report.text
    expect(text).toContain('环境检测报告')
    for (const section of ['【1】', '【2】', '【3】', '【4】', '【5】', '【6】', '【7】', '【8】']) {
      expect(text).toContain(section)
    }
    // 目录树里要有真实角色目录名，这是 OQ-7 #1 的原始证据
    expect(text).toContain(character)
    expect(text).toContain('带 @ 后缀：1 个')
    // 文件与归档文件名（OQ-7 #4）
    expect(text).toContain('current.gkp.jx3dat')
    expect(text).toContain('2026-12-06-21-30.gkp.jx3dat')
    // 字段清单（OQ-7 #3）
    expect(text).toContain('itemName')
    expect(text).toContain('GKP_DATA')
    // 回填清单里角色命名一项已经能打勾
    expect(text).toContain('- [x] 角色目录真实命名')
    expect(report.summary).toContain('角色数据目录 1 个')
  })

  it('账号层结构（UID@客户端/角色）能被统计，命名与 UID 结论按实际形态给出', async () => {
    const root = tempDir()
    const dataDir = join(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
    const gkp = join(dataDir, '198158383609986661@zhcn_hd', '素霏', 'userdata', 'gkp')
    mkdirSync(gkp, { recursive: true })
    writeFileSync(join(gkp, 'current.gkp.jx3dat'), LUA)
    writeFileSync(join(gkp, '2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat'), LUA)
    // 同层的区服目录没有 gkp，用来证明不会把"任意 @ 目录"当角色
    mkdirSync(join(dataDir, '#电信区_梦江南@zhcn_hd', 'userdata'), { recursive: true })

    const report = await buildEnvReport({
      root,
      dataDir,
      appVersion: '0.1.0',
      now: fixedNow(),
      sampleWindowMs: 0
    })
    const text = report.text

    expect(text).toContain('账号层目录（<数字>@<客户端>）：1 个')
    expect(text).toContain('账号层下的角色目录（含 userdata/gkp）：1 个')
    expect(text).toContain('结论：存在账号 UID 层')
    expect(text).toContain('- [x] 是否存在账号 UID 层')
    // 归档数只算真实的记录文件，current 单独计
    expect(text).toContain('归档 1 个')
  })

  it('第【1】节写清应用数据目录与采集状态，免得用户在安装目录里找 logs', async () => {
    const { root, dataDir } = makeTree()

    const report = await buildEnvReport({
      root,
      dataDir,
      appVersion: '0.1.0',
      now: fixedNow(),
      sampleWindowMs: 0,
      appDataDir: 'C:\\Users\\test\\AppData\\Roaming\\jx3-ledger',
      collectorState: 'watching'
    })

    expect(report.text).toContain('应用数据目录：C:\\Users\\test\\AppData\\Roaming\\jx3-ledger')
    expect(report.text).toContain('logs\\ 错误日志')
    expect(report.text).toContain('tmp\\ 快照')
    expect(report.text).toContain('采集状态：监听中')
  })

  it('没定位到 MY#DATA 也照出报告，只写明缺哪段', async () => {
    const root = tempDir()

    const report = await buildEnvReport({
      root,
      dataDir: null,
      appVersion: '0.1.0',
      now: fixedNow(),
      sampleWindowMs: 0
    })

    expect(report.text).toContain('未定位到 MY#DATA')
    expect(report.text).toContain('没有可读样本')
    expect(report.text).toContain('- [ ] 角色目录真实命名')
  })

  it('目录整个不存在时不抛错', async () => {
    const report = await buildEnvReport({
      root: join(tempDir(), '不存在的目录'),
      dataDir: null,
      appVersion: '0.1.0',
      now: fixedNow(),
      sampleWindowMs: 0
    })

    expect(report.text).toContain('目录存活：否')
  })

  it('生成过程只读：游戏目录下所有文件 mtime 与大小都不变', async () => {
    const { root, dataDir } = makeTree()

    const snapshot = (dir: string): string[] => {
      const rows: string[] = []
      const walk = (current: string): void => {
        for (const entry of readdirSync(current, { withFileTypes: true })) {
          const path = join(current, entry.name)
          const info = statSync(path)
          rows.push(`${path}:${info.size}:${info.mtimeMs}`)
          if (entry.isDirectory()) walk(path)
        }
      }
      walk(dir)
      return rows.sort()
    }

    const before = snapshot(root)
    await buildEnvReport({
      root,
      dataDir,
      appVersion: '0.1.0',
      now: fixedNow(),
      sampleWindowMs: 0
    })
    const after = snapshot(root)

    expect(after).toEqual(before)
  })
})

describe('报告落盘', () => {
  it('写到应用目录下的 reports，带 UTF-8 BOM 便于记事本打开', () => {
    const baseDir = tempDir()

    const path = saveEnvReport(baseDir, '报告正文', fixedNow())

    expect(path.startsWith(join(baseDir, 'reports'))).toBe(true)
    expect(path.endsWith('.txt')).toBe(true)
    const raw = readFileSync(path)
    expect(raw[0]).toBe(0xef)
    expect(raw.toString('utf-8').replace('\uFEFF', '')).toBe('报告正文')
  })
})
