import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { inspectGameDir, isGameDirAlive, locateMyData } from '@main/services/game-dir'

const tempDirs: string[] = []

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-dir-'))
  tempDirs.push(dir)
  return dir
}

function mkdirs(...segments: string[]): string {
  const path = join(...segments)
  mkdirSync(path, { recursive: true })
  return path
}

/** 给角色目录放上当前客户端形态：info.jx3dat + userdata/chat_log */
function seedRoleDir(roleDir: string, chatFileName = 'chatlog_a815af.v2.db'): string {
  const chatDir = mkdirs(roleDir, 'userdata', 'chat_log')
  writeFileSync(join(roleDir, 'info.jx3dat'), 'return {uid="432345564252924137",name="测试角色"}')
  const chatFile = join(chatDir, chatFileName)
  writeFileSync(chatFile, 'sqlite')
  mkdirs(roleDir, 'userdata')
  writeFileSync(join(roleDir, 'userdata', 'userdata.db'), 'sqlite')
  return chatFile
}

/** 造一棵「正式服」形态的目录树，返回 MY#DATA 路径 */
function buildHdTree(root: string): string {
  const dataDir = mkdirs(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
  seedRoleDir(join(dataDir, '432345564252924137@zhcn_hd'))
  return dataDir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('MY#DATA 定位', () => {
  it('选中 bin 层能定位到 zhcn_hd/interface/MY#DATA', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)

    expect(locateMyData(join(root, 'bin'))).toBe(dataDir)
  })

  it('选中 interface 层、MY#DATA 自身、游戏根目录都能命中同一个目录', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)

    expect(locateMyData(join(root, 'bin', 'zhcn_hd', 'interface'))).toBe(dataDir)
    expect(locateMyData(dataDir)).toBe(dataDir)
    expect(locateMyData(root)).toBe(dataDir)
  })

  it('经典版层级 bin/zhcn/interface 同样认得', () => {
    const root = makeRoot()
    const dataDir = mkdirs(root, 'bin', 'zhcn', 'interface', 'MY#DATA')

    expect(locateMyData(join(root, 'bin'))).toBe(dataDir)
  })

  it('bin 下没见过的客户端目录也认得（正式服的旗舰 / 无界都走这条）', () => {
    const root = makeRoot()
    const dataDir = mkdirs(root, 'bin', 'zhcn_ub', 'interface', 'MY#DATA')

    expect(locateMyData(root)).toBe(dataDir)
    expect(locateMyData(join(root, 'bin'))).toBe(dataDir)
  })

  it('无关目录返回 null', () => {
    const root = makeRoot()
    // 多套一层，避免"向上两层"探到系统临时目录里的其他数据
    const area = mkdirs(root, '某盘')
    mkdirs(area, '电影')
    mkdirs(area, '音乐')

    expect(locateMyData(join(area, '电影'))).toBeNull()
  })
})

describe('启动复检（只 stat）', () => {
  it('目录都在时为存活', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)

    expect(isGameDirAlive({ root, dataDir })).toBe(true)
  })

  it('根目录被改名后判失效', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)

    expect(isGameDirAlive({ root: join(root, '不在了'), dataDir })).toBe(false)
  })

  it('MY#DATA 不在了也判失效（插件被删或换客户端）', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)
    rmSync(dataDir, { recursive: true, force: true })

    expect(isGameDirAlive({ root, dataDir })).toBe(false)
  })
})

describe('四项校验', () => {
  it('正常目录四项全过，回显角色数且不再提旧归档', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)

    const result = inspectGameDir(join(root, 'bin'))

    expect(result.dataDir).toBe(dataDir)
    expect(result.characterCount).toBe(1)
    expect(result.canSave).toBe(true)
    expect(result.checks).toHaveLength(4)
    expect(result.checks.map((check) => check.id)).toEqual([
      'readable',
      'my-data',
      'character-data',
      'tree-writable'
    ])
    expect(result.checks.every((check) => check.passed)).toBe(true)
    expect(result.message).toContain('已定位到')
    expect(result.message).toContain('1 个角色')
    expect(result.message).not.toMatch(/金团|归档|GKP/i)
  })

  it('无关目录硬性失败，且给出"请选择包含 bin 的那一层"', () => {
    const root = makeRoot()
    const area = mkdirs(root, '某盘')
    const movieDir = mkdirs(area, '电影')

    const result = inspectGameDir(movieDir)

    expect(result.canSave).toBe(false)
    expect(result.dataDir).toBeNull()
    const myData = result.checks.find((check) => check.id === 'my-data')
    expect(myData?.passed).toBe(false)
    expect(myData?.message).toContain('请选择包含 bin 的那一层')
    expect(result.message).toBe(myData?.message)
  })

  it('刚装插件、还没打过本：只要登录过有角色信息，四项全过', () => {
    const root = makeRoot()
    const dataDir = mkdirs(root, 'bin', 'zhcn', 'interface', 'MY#DATA')
    const roleDir = mkdirs(dataDir, '198158383609986661@zhcn_hd')
    writeFileSync(join(roleDir, 'info.jx3dat'), 'return {uid="198158383609986661",name="柳风骨"}')
    mkdirs(roleDir, 'userdata', 'chat_log')

    const result = inspectGameDir(root)

    expect(result.canSave).toBe(true)
    expect(result.characterCount).toBe(1)
    expect(result.checks).toHaveLength(4)
    expect(result.checks.every((check) => check.passed)).toBe(true)
  })

  it('只有旧版 userdata/gkp、没有角色信息和聊天记录时，不算角色数据', () => {
    const root = makeRoot()
    const dataDir = mkdirs(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
    const gkpDir = mkdirs(dataDir, '梦江南@柳风骨', 'userdata', 'gkp')
    writeFileSync(join(gkpDir, 'current.gkp.jx3dat'), 'return {}')

    const result = inspectGameDir(root)

    expect(result.canSave).toBe(false)
    expect(result.characterCount).toBe(0)
    const character = result.checks.find((check) => check.id === 'character-data')
    expect(character?.passed).toBe(false)
    expect(character?.message).toContain('茗伊')
  })

  it('目录不存在：硬性失败并说明无访问权限', () => {
    const root = makeRoot()
    const area = mkdirs(root, '某盘')

    const result = inspectGameDir(join(area, '不存在的目录'))

    expect(result.canSave).toBe(false)
    const readable = result.checks.find((check) => check.id === 'readable')
    expect(readable?.passed).toBe(false)
    expect(readable?.message).toContain('不存在')
  })

  it('检查过程只读：角色文件的内容与 mtime 不变', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)
    const sample = join(dataDir, '432345564252924137@zhcn_hd', 'userdata', 'chat_log', 'chatlog_a815af.v2.db')
    const before = statSync(sample)

    inspectGameDir(join(root, 'bin'))

    const after = statSync(sample)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(after.size).toBe(before.size)
  })

  it('账号层多一层的结构（UID@客户端/角色/info.jx3dat + userdata/chat_log）也认', () => {
    const root = makeRoot()
    const dataDir = mkdirs(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
    seedRoleDir(join(dataDir, '198158383609986661@zhcn_hd', '素霏'))
    // 同层的区服目录、账号级统计目录没有角色信息/聊天记录，不该被算成角色数据目录
    mkdirs(dataDir, '#电信区_梦江南@zhcn_hd', 'userdata')
    mkdirs(dataDir, '!all-users@zhcn_hd', 'userdata', 'role_statistics')

    const result = inspectGameDir(join(root, 'bin'))

    expect(result.dataDir).toBe(dataDir)
    expect(result.characterCount).toBe(1)
    expect(result.canSave).toBe(true)
    expect(result.message).toContain('1 个角色数据目录')
    expect(result.checks.find((check) => check.id === 'character-data')?.passed).toBe(true)
  })
})