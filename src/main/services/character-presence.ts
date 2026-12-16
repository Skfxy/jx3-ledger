import { copyFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'

/**
 * 「现在谁在打、打到哪」—— 角色在场识别。
 *
 * 数据来自茗伊角色统计的账号级库（明文 SQLite，全服角色同一张表）：
 *   `<MY#DATA>/!all-users@<客户端>/userdata/role_statistics/dungeon_stat.v3.db`
 * 表 `DungeonInfo(guid, account, region, server, name, force, level, equip_score,
 *                copy_info, progress_info, time, extra)`
 *
 * 真机实测（2026-12-10 22:10）：
 * - 正在打的角色 `time` 是 22:08:59，几乎实时；
 * - 那个角色 20:05 下线后 `time` 就停在 20:05:18 不动了。
 * 所以「time 最新且在心跳窗口内」就是当前角色，判据非常干净，也不用等聊天库落盘。
 *
 * 注意：这个库是茗伊「角色统计」产出的。没装茗伊的用户没有它，
 * 调用方需要能接受 null（退回"看哪个角色目录在动"的兜底判断）。
 */

/** 心跳窗口默认值：超过这么久没更新，认为角色已下线/挂机 */
export const DEFAULT_IDLE_MS = 5 * 60 * 1000

/** 一行角色在场记录 */
export interface PresenceRow {
  /** 角色 ID，等于 MY#DATA 下的角色目录名（不含客户端后缀） */
  guid: string
  account: string
  region: string
  server: string
  /** 角色名，可能带 `·区服` 后缀 */
  name: string
  /** 门派编号（不是心法）：真机实测 23=霸刀、10=明教、0=无相楼，对照表见 shared/xinfa.ts 的 FORCE_SCHOOL */
  force: number
  level: number
  equipScore: number
  /** copy_info 里出现的副本 ID */
  dungeonIds: number[]
  /** 每个副本的 BOSS 通关标记 */
  progress: Record<number, boolean[]>
  /** 数据时间（Unix 秒） */
  at: number
}

/** 账号级统计库的位置；找不到返回 null */
export function presenceDbPath(dataDir: string): string | null {
  const candidates = [
    join(dataDir, '!all-users@zhcn_hd', 'userdata', 'role_statistics', 'dungeon_stat.v3.db'),
    join(dataDir, '!all-users@zhcn_wg', 'userdata', 'role_statistics', 'dungeon_stat.v3.db')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** `{[836]={1675}}` → [836] */
export function parseDungeonIds(copyInfo: string): number[] {
  const ids: number[] = []
  const pattern = /\[(\d+)\]/g
  let matched = pattern.exec(copyInfo)
  while (matched) {
    const id = Number(matched[1])
    if (!ids.includes(id)) ids.push(id)
    matched = pattern.exec(copyInfo)
  }
  return ids
}

/** `{[518]={false,false},[836]={true,true}}` → { 518: [false,false], 836: [true,true] } */
export function parseProgress(progressInfo: string): Record<number, boolean[]> {
  const result: Record<number, boolean[]> = {}
  const pattern = /\[(\d+)\]=\{([^}]*)\}/g
  let matched = pattern.exec(progressInfo)
  while (matched) {
    const id = Number(matched[1])
    const flags = matched[2]
      .split(',')
      .map((flag) => flag.trim())
      .filter((flag) => flag.length > 0)
      .map((flag) => flag === 'true')
    result[id] = flags
    matched = pattern.exec(progressInfo)
  }
  return result
}

/** 复制到临时目录再读：这个库游戏可能一直开着 */
function withReadonlyCopy<T>(file: string, fn: (db: Database.Database) => T, fallback: T): T {
  const dir = join(tmpdir(), 'jx3-presence')
  mkdirSync(dir, { recursive: true })
  const base = join(dir, `dungeon-${process.pid}-${Math.random().toString(36).slice(2, 8)}.db`)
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

/** 读出全部角色记录，按时间倒序 */
export function readPresence(dbFile: string): PresenceRow[] {
  return withReadonlyCopy(
    dbFile,
    (db) => {
      const rows = db
        .prepare(
          `SELECT guid, account, region, server, name, force, level, equip_score,
                  copy_info, progress_info, time
           FROM DungeonInfo ORDER BY time DESC`
        )
        .all() as Array<Record<string, unknown>>
      return rows.map((row) => {
        const copyInfo = String(row.copy_info ?? '{}')
        const progressInfo = String(row.progress_info ?? '{}')
        return {
          guid: String(row.guid ?? ''),
          account: String(row.account ?? ''),
          region: String(row.region ?? ''),
          server: String(row.server ?? ''),
          name: String(row.name ?? ''),
          force: Number(row.force ?? 0),
          level: Number(row.level ?? 0),
          equipScore: Number(row.equip_score ?? 0),
          dungeonIds: parseDungeonIds(copyInfo),
          progress: parseProgress(progressInfo),
          at: Number(row.time ?? 0)
        }
      })
    },
    []
  )
}

/**
 * 从记录里挑出"当前角色"。
 * `time` 在心跳窗口内 → 是在线的；多条都在线时取最新的那条（真机是单人单机，够用）。
 */
export function pickCurrent(
  rows: PresenceRow[],
  nowMs: number = Date.now(),
  idleMs: number = DEFAULT_IDLE_MS
): PresenceRow | null {
  const nowSeconds = Math.floor(nowMs / 1000)
  const alive = rows.filter((row) => nowSeconds - row.at <= Math.floor(idleMs / 1000))
  if (alive.length === 0) return null
  return alive.reduce((latest, row) => (row.at > latest.at ? row : latest), alive[0])
}

/** 这条记录是否在副本里（copy_info 非空） */
export function isInDungeon(row: PresenceRow): boolean {
  return row.dungeonIds.length > 0
}

/** 已击杀 BOSS 数（progress 里 true 的个数，取最大的那个副本） */
export function clearedBossCount(row: PresenceRow): number {
  let max = 0
  for (const id of row.dungeonIds) {
    const flags = row.progress[id] ?? []
    const count = flags.filter(Boolean).length
    if (count > max) max = count
  }
  return max
}

/** 角色名去掉 `·区服` 后缀 */
export function plainName(row: PresenceRow): string {
  return (row.name.split('·')[0] ?? row.name).trim()
}
