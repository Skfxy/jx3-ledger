import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { characterNameOf, inspectGameDir, isGameDirAlive, locateMyData } from '@main/services/game-dir'

const tempDirs: string[] = []

/** 一份最小但形状正确的插件数据（GBK 下的中文 + Lua 表特征） */
const LUA_SAMPLE = Buffer.concat([
  Buffer.from('return { GKP_Map = { szName = "'),
  Buffer.from([0xd5, 0xfd, 0xca, 0xbd, 0xb7, 0xfe]), // GBK「正式服」的一部分
  Buffer.from('" }, GKP_Record = {} }')
])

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

/** 造一棵「正式服」形态的目录树，返回 MY#DATA 路径 */
function buildHdTree(root: string): string {
  const dataDir = mkdirs(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
  const gkp = mkdirs(dataDir, '梦江南@柳风骨', 'userdata', 'gkp')
  writeFileSync(join(gkp, '2026-12-01-21-30.gkp.jx3dat'), LUA_SAMPLE)
  writeFileSync(join(gkp, 'current.gkp.jx3dat'), LUA_SAMPLE)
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

describe('五项校验', () => {
  it('正常目录五项全过，回显角色数与记录数', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)

    const result = inspectGameDir(join(root, 'bin'))

    expect(result.dataDir).toBe(dataDir)
    expect(result.characterCount).toBe(1)
    // current.gkp.jx3dat 不算"一场记录"，只算归档
    expect(result.recordCount).toBe(1)
    expect(result.canSave).toBe(true)
    expect(result.checks).toHaveLength(5)
    expect(result.checks.every((check) => check.passed)).toBe(true)
    expect(result.message).toContain('已定位到')
    expect(result.message).toContain('1 个角色')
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

  it('刚装插件、还没打过本：硬性全过，软性项没过，仍可保存', () => {
    const root = makeRoot()
    const dataDir = mkdirs(root, 'bin', 'zhcn', 'interface', 'MY#DATA')
    mkdirs(dataDir, '梦江南@柳风骨', 'userdata', 'gkp')

    const result = inspectGameDir(root)

    expect(result.canSave).toBe(true)
    expect(result.recordCount).toBe(0)
    const sample = result.checks.find((check) => check.id === 'sample-parse')
    expect(sample?.level).toBe('soft')
    expect(sample?.passed).toBe(false)
    expect(result.checks.some((check) => !check.passed)).toBe(true)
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

  it('检查过程只读：记录文件的内容与 mtime 不变', () => {
    const root = makeRoot()
    const dataDir = buildHdTree(root)
    const sample = join(dataDir, '梦江南@柳风骨', 'userdata', 'gkp', '2026-12-01-21-30.gkp.jx3dat')
    const before = statSync(sample)

    inspectGameDir(join(root, 'bin'))

    const after = statSync(sample)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(after.size).toBe(before.size)
  })

  it('半写/空文件不算可解析样本，但目录仍可保存', () => {
    const root = makeRoot()
    const dataDir = mkdirs(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
    const gkp = mkdirs(dataDir, '角色', 'userdata', 'gkp')
    writeFileSync(join(gkp, '2026-12-01-21-30.gkp.jx3dat'), Buffer.alloc(0))

    const result = inspectGameDir(root)

    expect(result.canSave).toBe(true)
    expect(result.checks.find((check) => check.id === 'sample-parse')?.passed).toBe(false)
  })

  it('账号层多一层的结构（UID@客户端/角色/userdata/gkp）也认', () => {
    const root = makeRoot()
    const dataDir = mkdirs(root, 'bin', 'zhcn_hd', 'interface', 'MY#DATA')
    // 真机报告里的形态：账号层目录带客户端后缀，角色名在它下一层
    const gkp = mkdirs(dataDir, '198158383609986661@zhcn_hd', '素霏', 'userdata', 'gkp')
    writeFileSync(join(gkp, '2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat'), LUA_SAMPLE)
    writeFileSync(join(gkp, 'current.gkp.jx3dat'), LUA_SAMPLE)
    // 同层的「区服@客户端」目录没有 userdata/gkp，不该被算成角色数据目录
    mkdirs(dataDir, '#电信区_梦江南@zhcn_hd', 'userdata')

    const result = inspectGameDir(join(root, 'bin'))

    expect(result.dataDir).toBe(dataDir)
    expect(result.characterCount).toBe(1)
    expect(result.recordCount).toBe(1)
    expect(result.canSave).toBe(true)
    expect(result.message).toContain('1 个角色数据目录')
    expect(result.checks.find((check) => check.id === 'character-data')?.passed).toBe(true)
  })
})

describe('characterNameOf', () => {
  it('账号层下面是角色名时用角色名', () => {
    expect(characterNameOf('198158383609986661@zhcn_hd/素霏')).toBe('素霏')
  })

  it('只有角色 ID 时不能把客户端标识当角色名', () => {
    // 真机形态：26 个目录全叫 zhcn_hd 会让所有角色的账混成一个人
    expect(characterNameOf('198158383609986661@zhcn_hd')).toBe('角色 986661')
    expect(characterNameOf('432345564259376294@zhcn_bd')).toBe('角色 376294')
  })

  it('同一账号下的两个角色目录彼此可区分', () => {
    const a = characterNameOf('198158383609986661@zhcn_hd')
    const b = characterNameOf('972777519516867910@zhcn_hd')
    expect(a).not.toBe(b)
  })
})
