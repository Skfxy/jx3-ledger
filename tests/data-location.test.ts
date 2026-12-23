import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import {
  MIGRATION_MARKER,
  hasLedgerData,
  migrateLegacyData,
  needsDataMigration,
  resolveDataLocation
} from '@main/services/data-location'

const MIGRATIONS_DIR = resolve('src/main/database/migrations')
const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // ignore
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('数据目录选择', () => {
  it('开发模式固定使用 %APPDATA%/jx3-ledger，不探测安装目录', () => {
    const appData = makeTempDir('appdata-')
    let probed = false
    const plan = resolveDataLocation(
      { appDataDir: appData, exePath: 'C:\\dev\\app.exe', isPackaged: false },
      () => {
        probed = true
        return true
      }
    )
    expect(plan.mode).toBe('development')
    expect(plan.root).toBe(join(appData, 'jx3-ledger'))
    expect(plan.targetDir).toBeNull()
    expect(probed).toBe(false)
  })

  it('打包版安装目录可写时使用 <安装目录>/data', () => {
    const appData = makeTempDir('appdata-')
    const executable = join(makeTempDir('install-'), '话游-剑三本地账册.exe')
    const plan = resolveDataLocation(
      { appDataDir: appData, exePath: executable, isPackaged: true },
      () => true
    )
    expect(plan.mode).toBe('install-dir')
    expect(plan.root).toBe(join(executable, '..', 'data'))
    expect(plan.legacyDir).toBe(join(appData, 'jx3-ledger'))
  })

  it('安装目录不可写时回退 %APPDATA%/jx3-ledger 并给出原因', () => {
    const appData = makeTempDir('appdata-')
    const executable = join(makeTempDir('install-'), 'app.exe')
    const plan = resolveDataLocation(
      { appDataDir: appData, exePath: executable, isPackaged: true },
      () => false
    )
    expect(plan.mode).toBe('appdata-fallback')
    expect(plan.root).toBe(join(appData, 'jx3-ledger'))
    expect(plan.fallbackReason).toBeTruthy()
  })
})

function seedLegacyData(): { root: string; legacyDir: string; targetDir: string } {
  const root = makeTempDir('legacy-migrate-')
  const legacyDir = join(root, 'jx3-ledger')
  const targetDir = join(root, 'install', 'data')
  mkdirSync(legacyDir, { recursive: true })

  writeFileSync(join(legacyDir, 'config.json'), '{"version":1}', 'utf-8')
  writeFileSync(join(legacyDir, 'float-ball.json'), '{"enabled":true}', 'utf-8')
  mkdirSync(join(legacyDir, 'logs'), { recursive: true })
  writeFileSync(join(legacyDir, 'logs', 'error.log'), 'err', 'utf-8')
  mkdirSync(join(legacyDir, 'Cache'), { recursive: true })
  writeFileSync(join(legacyDir, 'Cache', 'junk.bin'), 'cache', 'utf-8')

  const dbPath = join(legacyDir, 'jx3-ledger.db')
  const handle = connectDatabase(dbPath, MIGRATIONS_DIR)
  handle.db
    .prepare("INSERT INTO characters (name, server) VALUES ('叶无念', '梦江南')")
    .run()
  handle.close()

  return { root, legacyDir, targetDir }
}

describe('一次性数据迁移', () => {
  it('只迁移核心数据（不拷贝 Cache），校验账本后清理旧目录', () => {
    const { legacyDir, targetDir } = seedLegacyData()
    const plan = {
      root: targetDir,
      legacyDir,
      targetDir,
      mode: 'install-dir' as const
    }
    expect(needsDataMigration(plan)).toBe(true)

    const report = migrateLegacyData(legacyDir, targetDir)
    expect(report.status).toBe('migrated')
    expect(report.oldRemoved).toBe(true)
    expect(existsSync(legacyDir)).toBe(false)

    expect(existsSync(join(targetDir, 'config.json'))).toBe(true)
    expect(existsSync(join(targetDir, 'float-ball.json'))).toBe(true)
    expect(existsSync(join(targetDir, 'logs', 'error.log'))).toBe(true)
    expect(existsSync(join(targetDir, 'Cache'))).toBe(false)
    expect(existsSync(join(targetDir, MIGRATION_MARKER))).toBe(true)
    expect(JSON.parse(readFileSync(join(targetDir, MIGRATION_MARKER), 'utf-8')).from).toBe(legacyDir)

    const check = connectDatabase(join(targetDir, 'jx3-ledger.db'), MIGRATIONS_DIR, {
      existingOnly: true
    })
    handles.push(check)
    const row = check.db.prepare('SELECT name FROM characters').get() as { name: string }
    expect(row.name).toBe('叶无念')
    expect(hasLedgerData(targetDir)).toBe(true)
    expect(needsDataMigration(plan)).toBe(false)
  })

  it('损坏的旧库迁移校验失败：回滚目标并保留旧目录', () => {
    const root = makeTempDir('legacy-broken-')
    const legacyDir = join(root, 'jx3-ledger')
    const targetDir = join(root, 'install', 'data')
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, 'config.json'), '{}', 'utf-8')
    writeFileSync(join(legacyDir, 'jx3-ledger.db'), 'not a sqlite database', 'utf-8')

    const report = migrateLegacyData(legacyDir, targetDir)
    expect(report.status).toBe('failed')
    expect(existsSync(join(legacyDir, 'jx3-ledger.db'))).toBe(true)
    expect(existsSync(join(legacyDir, 'config.json'))).toBe(true)
    expect(existsSync(join(targetDir, 'jx3-ledger.db'))).toBe(false)
    expect(existsSync(join(targetDir, 'config.json'))).toBe(false)
    expect(existsSync(`${targetDir}-migrating`)).toBe(false)
  })

  it('目标已有账本时跳过迁移，不覆盖新数据', () => {
    const { legacyDir, targetDir } = seedLegacyData()
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(join(targetDir, 'jx3-ledger.db'), 'existing', 'utf-8')
    const report = migrateLegacyData(legacyDir, targetDir)
    expect(report.status).toBe('none')
    expect(existsSync(join(legacyDir, 'config.json'))).toBe(true)
    expect(readFileSync(join(targetDir, 'jx3-ledger.db'), 'utf-8')).toBe('existing')
  })
})