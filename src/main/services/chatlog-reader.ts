import { copyFileSync, existsSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import Database from 'better-sqlite3'

/**
 * 聊天记录库的只读读取层。
 *
 * 库的结构（真机 73 个库一致）：
 * - `ChatInfo(key, value)`：min_time / max_time / version / user_global_id
 * - `ChatLog(hash, type, time, talker, text, msg)`：`time` 是 Unix 秒，`text` 是纯文本
 *
 * 读取策略：
 * 1. 先按只读方式直接打开（游戏此时通常已经关库，没关也不会被我们写坏）；
 * 2. 打不开（WAL 需要 shm、被独占锁住）就复制到临时目录再开 —— 复制件随便折腾；
 * 3. 只按 `time > ?` 做增量，不碰全表扫描，21 MB 的库也是毫秒级。
 */

/** 每条聊天记录里我们真正会用到的东西 */
export interface ChatRow {
  /** Unix 秒 */
  time: number
  /** MSG_SYS / MSG_ROOM / MSG_MONEY / MSG_ITEM … */
  type: string
  talker: string
  text: string
}

/** 一个聊天库文件，以及它属于哪个角色目录 */
export interface ChatDbRef {
  file: string
  /** 相对 MY#DATA 的角色层，如 `432345564260373491@zhcn_hd` */
  characterKey: string
}

/** 聊天记录子目录（角色目录下） */
const CHAT_LOG_SUBDIR = 'userdata/chat_log'
/** 只认这种扩展名的库 */
const CHAT_DB_SUFFIX = '.v2.db'

function isChatDb(name: string): boolean {
  return name.toLowerCase().endsWith(CHAT_DB_SUFFIX)
}

/** 找出 dataDir 下所有角色的聊天库（不递归账号层以外的无关目录） */
export function listChatDbs(dataDir: string, characterKeys?: string[]): ChatDbRef[] {
  let entries: string[]
  try {
    entries = readdirSync(dataDir)
  } catch {
    return []
  }
  const allowed = characterKeys ? new Set(characterKeys) : null
  const result: ChatDbRef[] = []
  for (const entry of entries) {
    const characterKey = entry
    if (allowed && !allowed.has(characterKey)) continue
    const dir = join(dataDir, entry, ...CHAT_LOG_SUBDIR.split('/'))
    let files: string[]
    try {
      files = readdirSync(dir)
    } catch {
      continue
    }
    for (const file of files) {
      if (!isChatDb(file)) continue
      result.push({ file: join(dir, file), characterKey })
    }
  }
  return result
}

/** 文件 mtime（毫秒）；拿不到返回 0 */
export function dbMtime(file: string): number {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}

/**
 * 文件签名：大小 + mtime。大小也进来，是因为文件在同一毫秒内被改写后
 * mtime 可能不变，而大小会变；签名相同才认为"没动过"。
 * 拿不到返回空串。
 */
export function dbSignature(file: string): string {
  try {
    const info = statSync(file)
    return `${info.size}:${info.mtimeMs}`
  } catch {
    return ''
  }
}

interface Handle {
  db: Database.Database
  dispose: () => void
}

/**
 * 打开一个聊天库。默认只读直连；失败则复制副本再开（副本可写，用完删）。
 * 调用方负责 dispose。
 */
function openChatDb(file: string): Handle {
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true })
    db.pragma('busy_timeout = 200')
    return { db, dispose: () => db.close() }
  } catch {
    // 落到复制分支
  }

  const base = join(tmpdir(), `jx3-chatlog-${process.pid}-${Math.random().toString(36).slice(2, 10)}.db`)
  copyFileSync(file, base)
  const wal = `${file}-wal`
  if (existsSync(wal)) {
    try {
      copyFileSync(wal, `${base}-wal`)
    } catch {
      // 副本缺 WAL 也能读到已 checkpoint 的部分，不致命
    }
  }
  const db = new Database(base)
  db.pragma('busy_timeout = 200')
  return {
    db,
    dispose: () => {
      try {
        db.close()
      } catch {
        // 关不掉也无所谓，进程退出会一起回收
      }
      for (const path of [base, `${base}-wal`, `${base}-shm`]) {
        try {
          unlinkSync(path)
        } catch {
          // 不存在就跳过
        }
      }
    }
  }
}

/** 库里的最大时间戳（秒）；空库返回 0 */
export function readChatMaxTime(file: string): number {
  const handle = openChatDb(file)
  try {
    const row = handle.db
      .prepare('SELECT MAX(time) AS t FROM ChatLog')
      .get() as { t: number | null } | undefined
    return row?.t ?? 0
  } catch {
    return 0
  } finally {
    handle.dispose()
  }
}

/** ChatInfo 表（min_time / max_time / version / user_global_id） */
export function readChatInfo(file: string): Record<string, string> {
  const handle = openChatDb(file)
  try {
    const rows = handle.db.prepare('SELECT key, value FROM ChatInfo').all() as Array<{
      key: string
      value: string
    }>
    const info: Record<string, string> = {}
    for (const row of rows) info[row.key] = row.value
    return info
  } catch {
    return {}
  } finally {
    handle.dispose()
  }
}

/**
 * 增量读取：`time > sinceTime`，按时间升序。
 * 同一秒内的多条用 `hash` 兜底排序，保证多次调用的相对顺序稳定。
 */
export function readChatRowsSince(file: string, sinceTime: number, limit = 5000): ChatRow[] {
  const handle = openChatDb(file)
  try {
    const rows = handle.db
      .prepare(
        `SELECT time, type, talker, text FROM ChatLog
         WHERE time > ? ORDER BY time ASC, hash ASC LIMIT ?`
      )
      .all(sinceTime, limit) as ChatRow[]
    return rows.map((row) => ({
      time: row.time,
      type: row.type ?? '',
      talker: row.talker ?? '',
      text: row.text ?? ''
    }))
  } catch {
    return []
  } finally {
    handle.dispose()
  }
}

/**
 * 带前后校验的增量读取：读之前和读完之后各取一次文件签名，
 * 期间游戏改写了库（签名变了）就标记 `stable: false`，调用方丢弃本轮结果、下一轮重读，
 * 避免把半写状态的库读进账本。
 */
export function readChatRowsStable(
  file: string,
  sinceTime: number,
  limit = 5000
): { stable: boolean; rows: ChatRow[] } {
  const before = dbSignature(file)
  if (!before) return { stable: false, rows: [] }
  const rows = readChatRowsSince(file, sinceTime, limit)
  const after = dbSignature(file)
  return { stable: before === after, rows }
}

/** 角色层 key：`<dataDir>/<key>/userdata/chat_log/x.v2.db` → `<key>` */
export function characterKeyOf(dataDir: string, file: string): string {
  const rel = relative(dataDir, file)
  if (!rel || rel.startsWith('..')) return ''
  const parts = rel.split(sep)
  const cut = parts.length - 3
  return cut > 0 ? parts.slice(0, cut).join('/') : ''
}
