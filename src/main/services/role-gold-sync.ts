import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { MAX_CHARACTER_GOLD } from '@main/services/character-gold'

type Db = Database.Database

export interface GameGoldEntry {
  guid: string
  name: string
  server: string
  gold: number
}

/**
 * 从茗伊本地数据里尽力读取角色当前金币。
 *
 * 茗伊「角色统计」的金币存储随版本变化，且并非所有用户都开启；
 * 因此这里按**表结构探测**而不是硬编码某张表：
 * - 只读扫描 `MY#DATA/<角色>@zhcn_hd/userdata` 与 `!all-users@zhcn_hd/userdata` 下的 SQLite 文件；
 * - 找同时含身份列（guid 或 name+server）和金币列（gold / coin / money / currency / jin 等）的表；
 * - 值为 0~上限整数才接受；
 * - 找不到、格式不符、文件被占用一律返回空结果，绝不抛错、绝不写猜测值。
 *
 * 手动输入始终是权威兜底：自动同步只更新 `gold` 与 `gold_updated_at`，不碰 `gold_included`。
 */

function readDirSafe(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true })
  } catch {
    return []
  }
}

function collectSqliteFiles(dataDir: string): string[] {
  const found = new Set<string>()
  const addDb = (dir: string, recursive = false): void => {
    for (const entry of readDirSafe(dir)) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.db')) {
        found.add(join(dir, entry.name))
      } else if (recursive && entry.isDirectory()) {
        for (const child of readDirSafe(join(dir, entry.name))) {
          if (child.isFile() && child.name.toLowerCase().endsWith('.db')) {
            found.add(join(dir, entry.name, child.name))
          }
        }
      }
    }
  }

  for (const entry of readDirSafe(dataDir)) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('!all-users@')) {
      addDb(join(dataDir, entry.name, 'userdata', 'role_statistics'))
      addDb(join(dataDir, entry.name, 'userdata'))
    } else if (entry.name.includes('@zhcn_')) {
      // <guid>@zhcn_hd/userdata/userdata.db
      addDb(join(dataDir, entry.name, 'userdata'))
      addDb(join(dataDir, entry.name, 'userdata', 'role_statistics'))
    }
  }
  return [...found].filter((file) => {
    try {
      return statSync(file).size > 0 && statSync(file).size <= 64 * 1024 * 1024
    } catch {
      return false
    }
  })
}

/** 游戏开着时库可能被占用：复制到临时目录再只读打开 */
function withReadonlyCopy<T>(file: string, fn: (db: Db) => T, fallback: T): T {
  const dir = join(tmpdir(), 'jx3-gold-sync')
  mkdirSync(dir, { recursive: true })
  const base = join(dir, `gold-${process.pid}-${Math.random().toString(36).slice(2, 8)}.db`)
  try {
    copyFileSync(file, base)
    const db = new Database(base, { readonly: true, fileMustExist: true })
    try {
      return fn(db)
    } finally {
      db.close()
    }
  } catch {
    return fallback
  } finally {
    for (const path of [base, `${base}-wal`, `${base}-shm`]) {
      try {
        unlinkSync(path)
      } catch {
        // 不存在就跳过
      }
    }
  }
}

/** 列名是否像金币字段（排除 equip_score / 金币变化等非余额字段） */
export function isGoldColumn(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower.includes('equip') || lower.includes('score') || lower.includes('change')) return false
  if (lower.includes('gold_included')) return false
  return /(^|_)(gold|coin|money|currency|jin|cash)($|_)/.test(lower) || lower.includes('金币')
}

/** 从单个只读库中探测角色金币表 */
export function readGoldEntriesFromDb(db: Db): GameGoldEntry[] {
  let tables: string[] = []
  try {
    tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
        name: string
      }>
    ).map((row) => row.name)
  } catch {
    return []
  }

  const entries: GameGoldEntry[] = []
  for (const table of tables) {
    let columns: string[] = []
    try {
      columns = (
        db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all() as Array<{
          name: string
        }>
      ).map((col) => col.name)
    } catch {
      continue
    }
    const goldCol = columns.find(isGoldColumn)
    if (!goldCol) continue

    const lowerMap = new Map(columns.map((col) => [col.toLowerCase(), col]))
    const guidCol = lowerMap.get('guid')
    const nameCol = lowerMap.get('name') ?? lowerMap.get('rolename') ?? lowerMap.get('role_name')
    const serverCol = lowerMap.get('server')
    if (!guidCol && !nameCol) continue

    const selectCols = columns.filter((col) =>
      [guidCol, nameCol, serverCol, goldCol].some((target) => target && target === col)
    )
    const selectList = selectCols.map((col) => `"${col.replace(/"/g, '""')}"`).join(', ')
    const hasTime = lowerMap.has('time')
    const orderBy = hasTime ? ` ORDER BY "time" DESC` : ''
    let rows: Array<Record<string, unknown>> = []
    try {
      rows = db
        .prepare(`SELECT ${selectList} FROM "${table.replace(/"/g, '""')}"${orderBy} LIMIT 2000`)
        .all() as Array<Record<string, unknown>>
    } catch {
      continue
    }

    for (const row of rows) {
      const guid = guidCol ? String(row[guidCol] ?? '').trim() : ''
      const name = nameCol ? String(row[nameCol] ?? '').trim() : ''
      const server = serverCol ? String(row[serverCol] ?? '').trim() : ''
      const rawGold = row[goldCol]
      const gold = typeof rawGold === 'number' ? rawGold : Number(rawGold)
      if (!Number.isInteger(gold) || gold < 0 || gold > MAX_CHARACTER_GOLD) continue
      if (!guid && !name) continue
      entries.push({ guid, name, server, gold })
    }
  }
  return entries
}

/** 扫描游戏目录里可读的金币数据（测试与同步共用） */
export function readGameGoldEntries(dataDir: string): GameGoldEntry[] {
  if (!existsSync(dataDir)) return []
  const files = collectSqliteFiles(dataDir)
  const entries: GameGoldEntry[] = []
  // 最近修改的库优先，后面的重复项不覆盖已有值
  const sorted = files
    .map((file) => {
      try {
        return { file, mtime: statSync(file).mtimeMs }
      } catch {
        return { file, mtime: 0 }
      }
    })
    .sort((a, b) => b.mtime - a.mtime)

  const seenGuid = new Set<string>()
  const seenName = new Set<string>()
  for (const { file } of sorted) {
    const found = withReadonlyCopy(file, readGoldEntriesFromDb, [])
    for (const entry of found) {
      if (entry.guid) {
        if (seenGuid.has(entry.guid)) continue
        seenGuid.add(entry.guid)
      } else {
        const key = `${entry.name}\u0000${entry.server}`
        if (seenName.has(key)) continue
        seenName.add(key)
      }
      entries.push(entry)
    }
  }
  return entries
}

/**
 * 把扫描到的金币同步到 characters；只更新有变化的角色，返回更新条数。
 * 只写 `gold / gold_updated_at / updated_at`，不动 `gold_included`、不动手动刚写过的值之外的内容。
 */
export function syncCharacterGoldFromGame(db: Db, dataDir: string): number {
  const entries = readGameGoldEntries(dataDir)
  if (entries.length === 0) return 0

  const characters = db
    .prepare("SELECT id, name, server, COALESCE(role_dir, '') AS roleDir, COALESCE(gold, 0) AS gold FROM characters")
    .all() as Array<{ id: number; name: string; server: string; roleDir: string; gold: number }>

  const update = db.prepare(
    'UPDATE characters SET gold = ?, gold_updated_at = ?, updated_at = ? WHERE id = ?'
  )
  const now = new Date().toISOString()
  let changed = 0

  for (const entry of entries) {
    const hits = characters.filter((character) => {
      if (entry.guid && character.roleDir) {
        return character.roleDir === entry.guid || character.roleDir.startsWith(`${entry.guid}@`)
      }
      if (!entry.name) return false
      if (character.name !== entry.name) return false
      if (!entry.server) return true
      return character.server === entry.server
    })
    for (const character of hits) {
      if (character.gold === entry.gold) continue
      const info = update.run(entry.gold, now, now, character.id)
      if (info.changes > 0) {
        character.gold = entry.gold
        changed += 1
      }
    }
  }
  return changed
}