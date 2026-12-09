import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import iconv from 'iconv-lite'
import { connectDatabase } from '@main/database/connect'
import type { DatabaseHandle } from '@main/database/connect'
import { backfillArchives, importSnapshot, setDatabaseProvider } from '@main/services/importer'
import type { Snapshot } from '@main/services/gkp-watcher'
import { countRaids, listRaids } from '@main/services/ledger-store'
import { adjustRaidTotals } from '@main/services/ledger-edit'

/**
 * 导入调度层：文件 → 库 → 补偿。
 * 样本是真 GBK 编码的 Lua 文本，走的是和真机同一条解析链路（容器判定 → 解码 → 归一化）。
 */

const REAL_MIGRATIONS_DIR = resolve('src/main/database/migrations')
const ROLE_LABEL = '198158383609986661@zhcn_hd/素霏'

const tempDirs: string[] = []
const handles: DatabaseHandle[] = []

function makeDb(): DatabaseHandle {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-import-'))
  tempDirs.push(dir)
  const handle = connectDatabase(join(dir, 'test.db'), REAL_MIGRATIONS_DIR)
  handles.push(handle)
  return handle
}

function makeGkpDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'jx3-ledger-gkp-'))
  tempDirs.push(root)
  const dataDir = join(root, 'MY#DATA')
  const gkpDir = join(dataDir, ROLE_LABEL, 'userdata', 'gkp')
  mkdirSync(gkpDir, { recursive: true })
  return gkpDir
}

/** 一份形状正确的最小金团表（GBK 编码，和真机一致） */
function luaText(map: string, time: number, recordCount = 1): string {
  const records = Array.from(
    { length: recordCount },
    (_, index) =>
      `{ key = 'r${index}', szName = '物品${index}', szPlayer = '素霏', nMoney = ${1000 + index}, nTime = ${time + index}, nUiId = 1001 }`
  ).join(', ')
  return `return { GKP_Map = '${map}', GKP_Time = ${time}, GKP_Record = { ${records} }, GKP_Account = { { key = 'a1', szPlayer = '素霏', nGold = 1000, nTime = ${time} } } }`
}

function writeArchive(gkpDir: string, name: string, map: string, time: number): string {
  const file = join(gkpDir, name)
  writeFileSync(file, iconv.encode(luaText(map, time), 'gbk'))
  return file
}

afterEach(() => {
  setDatabaseProvider(() => null)
  for (const handle of handles.splice(0)) {
    try {
      handle.close()
    } catch {
      // Windows 上句柄偶发未释放，不影响断言结论
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('backfillArchives · 启动补偿', () => {
  it('三份归档一次补进来，第二次只跳过', async () => {
    const db = makeDb()
    setDatabaseProvider(() => db.db)
    const gkpDir = makeGkpDir()

    writeArchive(gkpDir, '2026-12-05-20-00-00_冷龙峰.gkp.jx3dat', '冷龙峰', 1791360000)
    writeArchive(gkpDir, '2026-12-06-20-00-00_冷龙峰.gkp.jx3dat', '冷龙峰', 1791446400)
    writeArchive(gkpDir, '2026-12-07-20-00-00_洛阳之战.gkp.jx3dat', '洛阳之战', 1791532800)

    const first = await backfillArchives(join(gkpDir, '..', '..', '..'))
    expect(first.imported).toBe(3)
    expect(first.failed).toBe(0)
    expect(countRaids(db.db)).toBe(3)

    const second = await backfillArchives(join(gkpDir, '..', '..', '..'))
    expect(second.imported).toBe(0)
    expect(second.skipped).toBe(3)
    expect(countRaids(db.db)).toBe(3)
  })

  it('current.gkp.jx3dat 不导入', async () => {
    const db = makeDb()
    setDatabaseProvider(() => db.db)
    const gkpDir = makeGkpDir()
    writeArchive(gkpDir, 'current.gkp.jx3dat', '进行中', 1791532800)

    const stats = await backfillArchives(join(gkpDir, '..', '..', '..'))
    expect(stats.scanned).toBe(0)
    expect(countRaids(db.db)).toBe(0)
  })

  it('复制改名不新增，乱码文件记一次失败', async () => {
    const db = makeDb()
    setDatabaseProvider(() => db.db)
    const gkpDir = makeGkpDir()

    const original = writeArchive(gkpDir, '2026-12-07-20-00-00_洛阳之战.gkp.jx3dat', '洛阳之战', 1791532800)
    const copy = join(gkpDir, '2026-12-07-20-00-00-1_洛阳之战.gkp.jx3dat')
    writeFileSync(copy, readFileSync(original))
    writeFileSync(join(gkpDir, '2026-12-07-21-00-00_坏文件.gkp.jx3dat'), Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]))

    const stats = await backfillArchives(join(gkpDir, '..', '..', '..'))
    expect(stats.imported).toBe(1)
    // 副本在哈希预检阶段就被挡掉，连解析都不做（这是补偿能扫 1000 份的前提）
    expect(stats.skipped).toBe(1)
    expect(stats.duplicated).toBe(0)
    expect(stats.failed).toBe(1)
    expect(countRaids(db.db)).toBe(1)
  })

  it('数据库未就绪时什么都不做', async () => {
    setDatabaseProvider(() => null)
    const gkpDir = makeGkpDir()
    writeArchive(gkpDir, '2026-12-07-20-00-00_洛阳之战.gkp.jx3dat', '洛阳之战', 1791532800)

    const stats = await backfillArchives(join(gkpDir, '..', '..', '..'))
    expect(stats.scanned).toBe(0)
    expect(stats.imported).toBe(0)
  })

  it('改过金额的场次再次导入同一文件，金额不被覆盖', async () => {
    const db = makeDb()
    setDatabaseProvider(() => db.db)
    const gkpDir = makeGkpDir()
    const root = join(gkpDir, '..', '..', '..')
    writeArchive(gkpDir, '2026-12-07-20-00-00_洛阳之战.gkp.jx3dat', '洛阳之战', 1791532800)

    await backfillArchives(root)
    const rows = listRaids(db.db)
    expect(rows).toHaveLength(1)
    const raidId = rows[0].id

    const adjusted = adjustRaidTotals(db.db, raidId, 'income', 2100)
    expect(adjusted.ok).toBe(true)

    const again = await backfillArchives(root)
    expect(again.imported).toBe(0)

    const after = db.db
      .prepare('SELECT income_total AS income, totals_locked AS locked FROM raids WHERE id = ?')
      .get(raidId) as { income: number; locked: number }
    expect(after.income).toBe(2100)
    expect(after.locked).toBe(1)
  })

  it('200 份合成归档全量导入在 40 秒内', async () => {
    const db = makeDb()
    setDatabaseProvider(() => db.db)
    const gkpDir = makeGkpDir()

    for (let index = 0; index < 200; index += 1) {
      const time = 1791000000 + index * 3600
      const name = `2026-12-0${(index % 9) + 1}-20-00-00_测试副本${index}.gkp.jx3dat`
      writeArchive(gkpDir, name, `测试副本${index}`, time)
    }

    const startedAt = Date.now()
    const stats = await backfillArchives(join(gkpDir, '..', '..', '..'))
    const elapsed = Date.now() - startedAt

    expect(stats.imported).toBe(200)
    expect(countRaids(db.db)).toBe(200)
    expect(elapsed).toBeLessThan(40_000)
  }, 120_000)
})

describe('importSnapshot · 监听触发', () => {
  it('归档快照导入一次，再导一次判重复', () => {
    const db = makeDb()
    setDatabaseProvider(() => db.db)
    const gkpDir = makeGkpDir()
    const file = writeArchive(gkpDir, '2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat', '洛阳之战', 1791532800)

    const snapshot: Snapshot = {
      sourcePath: file,
      snapshotPath: file,
      sourceCopyPath: file,
      character: ROLE_LABEL,
      fileName: '2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat',
      size: 512,
      mtimeMs: Date.now(),
      contentHash: 'snapshot-hash',
      isArchive: true
    }

    const first = importSnapshot(snapshot)
    expect(first?.status).toBe('success')
    expect(countRaids(db.db)).toBe(1)

    const second = importSnapshot(snapshot)
    expect(second?.status).toBe('duplicate')
    expect(countRaids(db.db)).toBe(1)

    const rows = listRaids(db.db)
    expect(rows[0].dungeon).toBe('25人英雄洛阳之战')
    expect(rows[0].difficulty).toBe('英雄')
    expect(rows[0].income).toBe(1000)
  })

  it('current 快照直接返回 null，不写库', () => {
    const db = makeDb()
    setDatabaseProvider(() => db.db)
    const gkpDir = makeGkpDir()
    const file = writeArchive(gkpDir, 'current.gkp.jx3dat', '进行中', 1791532800)

    const outcome = importSnapshot({
      sourcePath: file,
      snapshotPath: file,
      character: ROLE_LABEL,
      fileName: 'current.gkp.jx3dat',
      size: 512,
      mtimeMs: Date.now(),
      contentHash: 'current-hash',
      isArchive: false
    })

    expect(outcome).toBeNull()
    expect(countRaids(db.db)).toBe(0)
  })
})
