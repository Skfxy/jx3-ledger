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
  /** 茗伊快照里记录的数据时间（ISO）；结构化表没有时间时为 null */
  snapshotAt?: string | null
}

type MyBinaryValue = number | string | boolean | null | { [key: string]: MyBinaryValue }

export interface RoleStatGold {
  guid: string
  gold: number
}

export interface RoleStatSnapshot extends RoleStatGold {
  /** 茗伊角色统计自己记录的快照时间（不是文件 mtime，也不是同步时刻） */
  snapshotAt: string | null
}

/**
 * 从茗伊本地数据里读取角色当前金币。
 *
 * 主要数据源：`<guid>@zhcn_hd/userdata/userdata.db` 的 `data` 表，
 * key 为 `MY_RoleStatistics_RoleStat.tAlertTodayVal` 的二进制序列化 Lua 表，
 * 其中 `d.money = { nGold, nSilver, nCopper }` 就是角色当前金币。
 *
 * 同时保留旧版按表结构探测的逻辑，兼容其他茗伊版本/插件额外写入的金币表。
 * - 只读扫描 `MY#DATA/<角色>@zhcn_hd/userdata` 与 `!all-users@zhcn_hd/userdata` 下的 SQLite 文件；
 * - 金币值为 0~上限整数才接受；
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

const MAX_BINARY_DEPTH = 32

function ensureBytes(buffer: Buffer, offset: number, count: number): void {
  if (offset < 0 || count < 0 || offset + count > buffer.length) {
    throw new Error('truncated binary value')
  }
}

/** 解析茗伊二进制序列化 Lua 值：t=table, s=string, n=double, b=boolean, z/N=nil */
function decodeMyBinaryValue(
  buffer: Buffer,
  state: { offset: number },
  depth = 0
): MyBinaryValue {
  if (depth > MAX_BINARY_DEPTH) throw new Error('binary nesting too deep')
  ensureBytes(buffer, state.offset, 1)
  const tag = String.fromCharCode(buffer[state.offset])
  state.offset += 1

  if (tag === 'n') {
    ensureBytes(buffer, state.offset, 8)
    const value = buffer.readDoubleLE(state.offset)
    state.offset += 8
    return value
  }
  if (tag === 's') {
    ensureBytes(buffer, state.offset, 2)
    const length = buffer.readUInt16LE(state.offset)
    state.offset += 2
    ensureBytes(buffer, state.offset, length)
    const value = buffer.subarray(state.offset, state.offset + length).toString('utf8')
    state.offset += length
    return value
  }
  if (tag === 'b') {
    ensureBytes(buffer, state.offset, 1)
    const value = buffer[state.offset] !== 0
    state.offset += 1
    return value
  }
  if (tag === 'z' || tag === 'N') return null
  if (tag === 't') {
    ensureBytes(buffer, state.offset, 2)
    const count = buffer.readUInt16LE(state.offset)
    state.offset += 2
    const table = Object.create(null) as { [key: string]: MyBinaryValue }
    for (let index = 0; index < count; index += 1) {
      const key = decodeMyBinaryValue(buffer, state, depth + 1)
      const value = decodeMyBinaryValue(buffer, state, depth + 1)
      table[String(key)] = value
    }
    return table
  }
  throw new Error(`unsupported binary tag: ${tag}`)
}

function isBinaryRecord(value: MyBinaryValue): value is { [key: string]: MyBinaryValue } {
  return typeof value === 'object' && value !== null
}

function toFiniteNumber(value: MyBinaryValue | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value
}

function parseRoleStatSnapshotValue(buffer: Buffer): RoleStatSnapshot | null {
  try {
    const root = decodeMyBinaryValue(buffer, { offset: 0 })
    if (!isBinaryRecord(root)) return null
    const d = root.d
    if (!isBinaryRecord(d)) return null
    const money = d.money
    if (!isBinaryRecord(money)) return null

    const goldPart = toFiniteNumber(money.nGold)
    const silverPart = money.nSilver === undefined ? 0 : toFiniteNumber(money.nSilver)
    const copperPart = money.nCopper === undefined ? 0 : toFiniteNumber(money.nCopper)
    if (goldPart === null || goldPart < 0) return null
    if (silverPart === null || silverPart < 0) return null
    if (copperPart === null || copperPart < 0) return null

    const total = goldPart + silverPart / 100 + copperPart / 10000
    if (!Number.isFinite(total) || total < 0) return null
    const gold = Math.floor(total + 1e-6)
    if (!Number.isInteger(gold) || gold < 0 || gold > MAX_CHARACTER_GOLD) return null

    const guid = typeof d.guid === 'string' ? d.guid.trim() : ''
    let snapshotAt: string | null = null
    const timeValue = toFiniteNumber(d.time) ?? toFiniteNumber(d.nTime)
    if (timeValue !== null && timeValue >= 946684800 && timeValue <= Date.now() / 1000 + 86400 * 2) {
      snapshotAt = new Date(timeValue * 1000).toISOString()
    }
    return { guid, gold, snapshotAt }
  } catch {
    return null
  }
}

/** 从 tAlertTodayVal 二进制值中提取 d.money、guid 以及快照时间 */
export function parseRoleStatSnapshot(buffer: Buffer): RoleStatSnapshot | null {
  return parseRoleStatSnapshotValue(buffer)
}

/** 从 tAlertTodayVal 二进制值中提取 d.money 的当前金币（单位：金，向下取整） */
export function parseRoleStatGold(buffer: Buffer): RoleStatGold | null {
  const snapshot = parseRoleStatSnapshotValue(buffer)
  return snapshot ? { guid: snapshot.guid, gold: snapshot.gold } : null
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

function readTableColumns(db: Db, table: string): string[] {
  try {
    return (
      db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>
    ).map((col) => col.name)
  } catch {
    return []
  }
}

function readTableNames(db: Db): string[] {
  try {
    return (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
        name: string
      }>
    ).map((row) => row.name)
  } catch {
    return []
  }
}

/** 读取 userdata.db 这类 key/value 表里的角色统计金币 */
function readRoleStatEntriesFromDb(db: Db): GameGoldEntry[] {
  const entries: GameGoldEntry[] = []
  for (const table of readTableNames(db)) {
    const columns = readTableColumns(db, table)
    const lowerMap = new Map(columns.map((col) => [col.toLowerCase(), col]))
    const keyCol = lowerMap.get('key')
    const valueCol = lowerMap.get('value')
    if (!keyCol || !valueCol) continue

    let rows: Array<{ keyValue?: unknown; rawValue?: unknown }> = []
    try {
      rows = db
        .prepare(
          `SELECT ${quoteIdent(keyCol)} AS keyValue, ${quoteIdent(valueCol)} AS rawValue
             FROM ${quoteIdent(table)}
            WHERE ${quoteIdent(keyCol)} LIKE ?
            LIMIT 50`
        )
        .all('%tAlertTodayVal%') as Array<{ keyValue?: unknown; rawValue?: unknown }>
    } catch {
      continue
    }

    for (const row of rows) {
      if (!String(row.keyValue ?? '').includes('tAlertTodayVal')) continue
      const raw = row.rawValue
      let buffer: Buffer | null = null
      if (Buffer.isBuffer(raw)) buffer = raw
      else if (raw instanceof Uint8Array) buffer = Buffer.from(raw)
      if (!buffer || buffer.length === 0) continue
      const parsed = parseRoleStatSnapshot(buffer)
      if (!parsed) continue
      entries.push({
        guid: parsed.guid,
        name: '',
        server: '',
        gold: parsed.gold,
        snapshotAt: parsed.snapshotAt
      })
    }
  }
  return entries
}

/** 列名是否像金币字段（排除 equip_score / 金币变化等非余额字段） */
export function isGoldColumn(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower.includes('equip') || lower.includes('score') || lower.includes('change')) return false
  if (lower.includes('gold_included')) return false
  return /(^|_)(gold|coin|money|currency|jin|cash)($|_)/.test(lower) || lower.includes('金币')
}

/** 从单个只读库中读取角色金币：优先角色统计二进制字段，再结构探测金币表 */
export function readGoldEntriesFromDb(db: Db): GameGoldEntry[] {
  const entries: GameGoldEntry[] = readRoleStatEntriesFromDb(db)
  const tables = readTableNames(db)

  for (const table of tables) {
    const columns = readTableColumns(db, table)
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
    const selectList = selectCols.map(quoteIdent).join(', ')
    const hasTime = lowerMap.has('time')
    const orderBy = hasTime ? ` ORDER BY "time" DESC` : ''
    let rows: Array<Record<string, unknown>> = []
    try {
      rows = db
        .prepare(`SELECT ${selectList} FROM ${quoteIdent(table)}${orderBy} LIMIT 2000`)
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
      entries.push({ guid, name, server, gold, snapshotAt: null })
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

export interface CharacterGoldSnapshot {
  gold: number
  snapshotAt: string | null
}

interface CachedSnapshot {
  signature: string
  value: CharacterGoldSnapshot | null
}

/** 文件 -> 上次解析结果；mtime/size 没变就不再打开 SQLite */
const snapshotCache = new Map<string, CachedSnapshot>()

/** 手动恢复自动同步后清掉缓存，让下一轮轮询重新读一次 */
export function clearGoldSnapshotCache(): void {
  snapshotCache.clear()
}

function locateRoleUserdata(dataDir: string, guid: string): { file: string; signature: string } | null {
  if (!guid || !existsSync(dataDir)) return null
  for (const entry of readDirSafe(dataDir)) {
    if (!entry.isDirectory()) continue
    if (entry.name !== guid && !entry.name.startsWith(`${guid}@`)) continue
    const file = join(dataDir, entry.name, 'userdata', 'userdata.db')
    try {
      if (!existsSync(file)) continue
      const stat = statSync(file)
      if (!stat.isFile() || stat.size <= 0) continue
      return { file, signature: `${stat.mtimeMs}:${stat.size}` }
    } catch {
      // 文件正在被游戏改写时跳过这一轮
    }
  }
  return null
}

/** 只读当前角色自己的 userdata.db；文件 mtime/size 未变时直接返回缓存 */
export function readCharacterGoldSnapshot(dataDir: string, guid: string): CharacterGoldSnapshot | null {
  const located = locateRoleUserdata(dataDir, guid)
  if (!located) return null
  const cached = snapshotCache.get(located.file)
  if (cached && cached.signature === located.signature) return cached.value

  const found = withReadonlyCopy(
    located.file,
    (db) => {
      const hit = readRoleStatEntriesFromDb(db).find((item) => item.guid === guid)
      if (!hit) return null
      return { gold: hit.gold, snapshotAt: hit.snapshotAt ?? null }
    },
    null
  )
  snapshotCache.set(located.file, { signature: located.signature, value: found })
  return found
}

/** 只读当前角色自己的 userdata.db，返回金币数（兼容旧调用） */
export function readCharacterGoldFromGame(dataDir: string, guid: string): number | null {
  return readCharacterGoldSnapshot(dataDir, guid)?.gold ?? null
}

function isSnapshotTooOld(existing: string | null, incoming: string | null): boolean {
  if (!incoming) return existing !== null
  if (!existing) return false
  // ISO（UTC）字符串可直接字典序比较；同一时刻不重复覆盖
  return incoming <= existing
}

/**
 * 把扫描到的金币同步到 characters；只更新有变化、非手动、且快照时间不倒退的角色。
 * 只写 `gold / gold_updated_at / gold_snapshot_at / updated_at`，不动 `gold_included` 与 `gold_manual`。
 */
function applyGoldEntries(db: Db, entries: GameGoldEntry[]): number {
  if (entries.length === 0) return 0

  const characters = db
    .prepare(
      `SELECT id, name, server, COALESCE(role_dir, '') AS roleDir,
              COALESCE(gold, 0) AS gold, COALESCE(gold_manual, 0) AS goldManual,
              gold_snapshot_at AS goldSnapshotAt
         FROM characters`
    )
    .all() as Array<{
    id: number
    name: string
    server: string
    roleDir: string
    gold: number
    goldManual: number
    goldSnapshotAt: string | null
  }>

  const update = db.prepare(
    `UPDATE characters
        SET gold = ?, gold_updated_at = ?, gold_snapshot_at = ?, updated_at = ?
      WHERE id = ? AND COALESCE(gold_manual, 0) = 0`
  )
  const now = new Date().toISOString()
  let changed = 0

  for (const entry of entries) {
    if (!Number.isInteger(entry.gold) || entry.gold < 0 || entry.gold > MAX_CHARACTER_GOLD) continue
    // 有 guid 只认 role_dir 精确匹配（绝不按名字/区服兜底，避免同名或占位角色串值）
    const hits = entry.guid
      ? characters.filter(
          (character) =>
            character.roleDir === entry.guid || character.roleDir.startsWith(`${entry.guid}@`)
        )
      : entry.name
        ? characters.filter(
            (character) =>
              character.name === entry.name &&
              (!entry.server || character.server === entry.server)
          )
        : []

    for (const character of hits) {
      if (character.goldManual === 1) continue
      const incomingAt = entry.snapshotAt ?? null
      if (isSnapshotTooOld(character.goldSnapshotAt, incomingAt)) continue
      const sameGold = character.gold === entry.gold
      const sameTime = (character.goldSnapshotAt ?? null) === incomingAt
      if (sameGold && sameTime) continue
      const info = update.run(entry.gold, now, incomingAt, now, character.id)
      if (info.changes > 0) {
        character.gold = entry.gold
        character.goldSnapshotAt = incomingAt
        changed += 1
      }
    }
  }
  return changed
}

export function syncCharacterGoldFromGame(db: Db, dataDir: string): number {
  return applyGoldEntries(db, readGameGoldEntries(dataDir))
}

/** 仅同步当前在线角色的金币（在线期间定时调用，避免每次全量扫描） */
export function syncCharacterGoldForGuid(db: Db, dataDir: string, guid: string): number {
  const snapshot = readCharacterGoldSnapshot(dataDir, guid)
  if (!snapshot) return 0
  return applyGoldEntries(db, [
    { guid, name: '', server: '', gold: snapshot.gold, snapshotAt: snapshot.snapshotAt }
  ])
}