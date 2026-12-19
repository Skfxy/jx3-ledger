import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import iconv from 'iconv-lite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parseRoleInfoText,
  pickCurrentRoleEvidence,
  readRoleInfo,
  scanRoleEvidence
} from '@main/services/current-role'

const tempDirs: string[] = []

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-current-role-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function infoText(uid: string, name: string, server = '梦江南'): string {
  return `return {region="电信区",id=1,time_str="20261219212200",time=1797686520,server_origin="电信区",region_origin="${server}",uid="${uid}",name="${name}",server="${server}",version="1.6.0.10132",branch="remake",lang="zhcn",edition="zhcn_hd"}`
}

interface FixtureRole {
  guid: string
  name: string
  released: boolean
  sgAgeMs: number
  logAgeMs: number
}

function buildFixture(roles: FixtureRole[], gameStartAgoMs = 60_000): { dataDir: string; gameStartedAtMs: number } {
  const root = makeTempRoot()
  const interfaceDir = join(root, 'interface')
  const dataDir = join(interfaceDir, 'MY#DATA')
  const sgDir = join(interfaceDir, 'SG#data')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(sgDir, { recursive: true })
  const now = Date.now()
  const gameStartedAtMs = now - gameStartAgoMs

  for (const role of roles) {
    const roleDir = join(dataDir, `${role.guid}@zhcn_hd`)
    const logDir = join(roleDir, 'logs', '2026-12-19')
    mkdirSync(logDir, { recursive: true })
    writeFileSync(join(roleDir, 'info.jx3dat'), iconv.encode(infoText(role.guid, role.name), 'gbk'))
    const logFile = join(
      logDir,
      `JX3_MY_local_zhcn_hd_1.6.0.10132_${role.guid.slice(-5)}_2026-12-19_20-00-00.log`
    )
    const body = role.released
      ? '[MY] load\nOnUserSettingsRelease\n'
      : '[MY] load\n[MY] still online\n'
    writeFileSync(logFile, body)
    const sgFile = join(sgDir, `${role.guid}.jx3dat`)
    writeFileSync(sgFile, 'x')
    const sgTime = new Date(now - role.sgAgeMs)
    utimesSync(sgFile, sgTime, sgTime)
    const logTime = new Date(now - role.logAgeMs)
    utimesSync(logFile, logTime, logTime)
  }
  return { dataDir, gameStartedAtMs }
}

describe('parseRoleInfoText', () => {
  it('解析 info.jx3dat 的 uid / name / server', () => {
    expect(parseRoleInfoText(infoText('198158383609986661', '素霏'))).toMatchObject({
      uid: '198158383609986661',
      name: '素霏',
      server: '梦江南',
      edition: 'zhcn_hd'
    })
  })

  it('uid 不是数字或 name 缺失时返回 null', () => {
    expect(parseRoleInfoText('return {uid="abc",name="x",server="y"}')).toBeNull()
    expect(parseRoleInfoText('return {uid="123",name="",server="y"}')).toBeNull()
  })

  it('读取 GBK 编码的 info.jx3dat', () => {
    const root = makeTempRoot()
    writeFileSync(join(root, 'info.jx3dat'), iconv.encode(infoText('432345564259376294', '叶无念'), 'gbk'))
    expect(readRoleInfo(root)?.name).toBe('叶无念')
  })
})

describe('scanRoleEvidence / pickCurrentRoleEvidence', () => {
  it('已下线角色（日志含 OnUserSettingsRelease）不算当前角色，未释放的才是', () => {
    const { dataDir, gameStartedAtMs } = buildFixture([
      { guid: '111', name: '陆瑾叶', released: true, sgAgeMs: 3000, logAgeMs: 2000 },
      { guid: '222', name: '叶无念', released: true, sgAgeMs: 2000, logAgeMs: 1000 },
      { guid: '333', name: '素霏', released: false, sgAgeMs: 1000, logAgeMs: 500 }
    ])
    const evidences = scanRoleEvidence(dataDir, gameStartedAtMs)
    expect(evidences.map((item) => item.name).sort()).toEqual(['叶无念', '素霏', '陆瑾叶'].sort())
    expect(pickCurrentRoleEvidence(evidences)?.name).toBe('素霏')
  })

  it('当前角色释放后（切到角色选择/下线）返回 null', () => {
    const { dataDir, gameStartedAtMs } = buildFixture([
      { guid: '333', name: '素霏', released: true, sgAgeMs: 1000, logAgeMs: 500 }
    ])
    expect(pickCurrentRoleEvidence(scanRoleEvidence(dataDir, gameStartedAtMs))).toBeNull()
  })

  it('进程启动前写过的 SG 文件不算本次会话角色', () => {
    const { dataDir, gameStartedAtMs } = buildFixture([
      { guid: '444', name: '旧角色', released: false, sgAgeMs: 120_000, logAgeMs: 500 }
    ])
    expect(scanRoleEvidence(dataDir, gameStartedAtMs)).toHaveLength(0)
  })

  it('多个未释放角色时取活动最新的那个', () => {
    const { dataDir, gameStartedAtMs } = buildFixture([
      { guid: '555', name: '备选', released: false, sgAgeMs: 1000, logAgeMs: 8000 },
      { guid: '666', name: '最新', released: false, sgAgeMs: 1000, logAgeMs: 1000 }
    ])
    expect(pickCurrentRoleEvidence(scanRoleEvidence(dataDir, gameStartedAtMs))?.name).toBe('最新')
  })
})