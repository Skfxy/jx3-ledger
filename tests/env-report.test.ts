import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildEnvReport, saveEnvReport } from '@main/services/env-report'

/**
 * 报告生成是"用户在真机上点一次、把结果发回来"的功能，
 * 所以测试重点不是排版，而是：当前功能相关的信息都在、缺数据不抛错、绝不写游戏目录。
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

/** 只用 ASCII 写角色信息，readRoleInfo 按 GBK 解码也能正确读出 */
function roleInfo(uid: string, name: string, server = 'MenJiang'): string {
  return `return {uid="${uid}",name="${name}",server="${server}"}`
}

interface Tree {
  root: string
  dataDir: string
}

function seedRole(roleDir: string, uid: string, name: string): void {
  mkdirSync(join(roleDir, 'userdata', 'chat_log'), { recursive: true })
  mkdirSync(join(roleDir, 'userdata', 'combat_logs'), { recursive: true })
  writeFileSync(join(roleDir, 'info.jx3dat'), roleInfo(uid, name))
  writeFileSync(join(roleDir, 'userdata', 'chat_log', 'chatlog_a815af.v2.db'), Buffer.alloc(256, 1))
  writeFileSync(join(roleDir, 'userdata', 'userdata.db'), Buffer.alloc(64, 2))
  writeFileSync(join(roleDir, 'userdata', 'combat_logs', '2026-12-25_20-00-00.jcl'), Buffer.alloc(32, 3))
}

function makeTree(): Tree {
  const root = tempDir()
  const dataDir = join(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
  seedRole(join(dataDir, '432345564252924137@zhcn_hd'), '432345564252924137', 'RoleA')
  const statsDir = join(dataDir, '!all-users@zhcn_hd', 'userdata', 'role_statistics')
  mkdirSync(statsDir, { recursive: true })
  writeFileSync(join(statsDir, 'dungeon_stat.v3.db'), 'sqlite')
  return { root, dataDir }
}

function fixedNow(): Date {
  return new Date('2026-12-25T22:30:00+08:00')
}

describe('环境检测报告', () => {
  it('五类当前信息都有内容，且不再出现旧 GKP/归档内容', async () => {
    const { root, dataDir } = makeTree()

    const report = await buildEnvReport({
      root,
      dataDir,
      appVersion: '1.1.7',
      now: fixedNow()
    })

    const text = report.text
    expect(text).toContain('环境检测报告')
    for (const section of ['【1】', '【2】', '【3】', '【4】', '【5】']) {
      expect(text).toContain(section)
    }
    expect(text).toContain('432345564252924137@zhcn_hd')
    expect(text).toContain('RoleA（MenJiang）')
    expect(text).toContain('chatlog_a815af.v2.db')
    expect(text).toContain('userdata.db')
    expect(text).toContain('dungeon_stat.v3.db')
    expect(text).toContain('info.jx3dat 可读角色：1 / 1')
    expect(text).toContain('有聊天记录库的角色：1 / 1')
    expect(text).toContain('有金币快照（userdata.db）的角色：1 / 1')
    expect(text).toContain('战斗日志（.jcl）总数：1')
    expect(text).not.toMatch(/gkp|GKP|归档/i)
    expect(report.summary).toContain('角色数据目录 1 个、聊天记录库 1 个')
    expect(report.summary).toContain('已定位 MY#DATA')
    expect(report.generatedAt).toBe(fixedNow().toISOString())
  })

  it('账号层多一层的历史结构也能统计，区服目录与账号统计目录不算角色', async () => {
    const root = tempDir()
    const dataDir = join(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
    seedRole(join(dataDir, '198158383609986661@zhcn_hd', 'RoleB'), '198158383609986661', 'RoleB')
    // 同层的区服目录与 !all-users 没有角色信息或聊天记录，不能被算成角色数据目录
    mkdirSync(join(dataDir, '#电信区_梦江南@zhcn_hd', 'userdata'), { recursive: true })
    mkdirSync(join(dataDir, '!all-users@zhcn_hd', 'userdata'), { recursive: true })

    const report = await buildEnvReport({
      root,
      dataDir,
      appVersion: '1.1.7',
      now: fixedNow()
    })

    expect(report.text).toContain('角色数据目录（1 个）')
    expect(report.text).toContain('198158383609986661@zhcn_hd/RoleB')
    const roleSection = report.text.split('【3】')[1]?.split('【4】')[0] ?? ''
    expect(roleSection).not.toContain('#电信区_梦江南@zhcn_hd')
    expect(roleSection).not.toContain('!all-users@zhcn_hd')
    expect(report.summary).toContain('角色数据目录 1 个、聊天记录库 1 个')
  })

  it('第【1】节写清应用数据目录与采集状态，只列当前 logs / reports', async () => {
    const { root, dataDir } = makeTree()

    const report = await buildEnvReport({
      root,
      dataDir,
      appVersion: '1.1.7',
      now: fixedNow(),
      appDataDir: 'C:\\Users\\test\\AppData\\Roaming\\jx3-ledger',
      collectorState: 'watching'
    })

    expect(report.text).toContain('应用数据目录：C:\\Users\\test\\AppData\\Roaming\\jx3-ledger')
    expect(report.text).toContain('logs\\ 错误日志')
    expect(report.text).toContain('reports\\ 检测报告')
    expect(report.text).not.toContain('tmp\\')
    expect(report.text).not.toContain('sources\\')
    expect(report.text).toContain('采集状态：监听中')
    expect(report.text).toContain('客户端层：zhcn_hd')
  })

  it('没定位到 MY#DATA 也照出报告，只写明缺哪段', async () => {
    const root = tempDir()

    const report = await buildEnvReport({
      root,
      dataDir: null,
      appVersion: '1.1.7',
      now: fixedNow()
    })

    expect(report.text).toContain('未定位到 MY#DATA')
    expect(report.text).toContain('没有找到 userdata/chat_log 下的 .db 文件')
    expect(report.summary).toContain('角色数据目录 0 个、聊天记录库 0 个')
  })

  it('目录整个不存在时不抛错', async () => {
    const report = await buildEnvReport({
      root: join(tempDir(), '不存在的目录'),
      dataDir: null,
      appVersion: '1.1.7',
      now: fixedNow()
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
      appVersion: '1.1.7',
      now: fixedNow()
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