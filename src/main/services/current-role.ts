import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import iconv from 'iconv-lite'

/**
 * 当前登录角色识别（参考 JX3TNT 的 role-session 观察器）。
 *
 * 只用游戏目录里的只读证据，不读内存、不注入：
 * 1. 游戏进程 `JX3ClientX64.exe` 在跑，并拿到它的启动时间；
 * 2. `<interface>/SG#data/<guid>.jx3dat` 在进程启动后（容差 5s）被写过 → 这个角色这次开过场；
 * 3. `<MY#DATA>/<guid>@zhcn_hd/info.jx3dat` 存在且 uid 对得上 → 拿到 name / server；
 * 4. `<role>/logs/<日期>/JX3_MY_*.log` 在进程启动后创建；日志里出现
 *    `OnUserSettingsRelease` 说明该角色已经下线/切走，没出现才是当前在线角色。
 *
 * 没有 SG#data 或日志的旧客户端会走 `current-role-runtime` 里的 dungeon_stat 兜底。
 */

export const RELEASE_MARKER = Buffer.from('OnUserSettingsRelease', 'ascii')
const MAX_LOG_BYTES = 2 * 1024 * 1024
const PROCESS_TOLERANCE_MS = 5000
const MY_LOG_PATTERN = /^JX3_MY_[A-Za-z0-9_.-]+\.log$/i
const SG_FILE_PATTERN = /^([0-9]{1,128})\.jx3dat$/i

export interface ParsedRoleInfo {
  uid: string
  name: string
  server: string
  region: string
  edition: string
}

export interface RoleEvidence {
  guid: string
  roleDir: string
  name: string
  server: string
  sessionStartedAtMs: number
  activityAtMs: number
  releasedAtMs: number | null
}

/** `info.jx3dat` 是 GBK 的 Lua table 文本，只挑需要的安全字段 */
export function parseRoleInfoText(text: string): ParsedRoleInfo | null {
  const field = (key: string): string => {
    const matched = new RegExp(`${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text)
    return matched ? matched[1] : ''
  }
  const uid = field('uid')
  const name = field('name').trim()
  if (!/^\d{1,128}$/.test(uid) || name.length === 0) return null
  return {
    uid,
    name,
    server: field('server').trim(),
    region: field('region').trim(),
    edition: field('edition').trim()
  }
}

export function readRoleInfo(roleDir: string): ParsedRoleInfo | null {
  try {
    const file = join(roleDir, 'info.jx3dat')
    if (!existsSync(file)) return null
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 1024 * 1024) return null
    const bytes = readFileSync(file)
    return parseRoleInfoText(iconv.decode(bytes, 'gbk'))
  } catch {
    return null
  }
}

/** SG#data 在 MY#DATA 的兄弟目录（.../interface/SG#data） */
export function sgDataDirOf(dataDir: string): string {
  return join(dirname(dataDir), 'SG#data')
}

/** 游戏进程启动后（容差 5s）被写过的 SG 角色文件 */
export function listSgRoleGuids(sgDir: string, gameStartedAtMs: number): string[] {
  if (gameStartedAtMs <= 0) return []
  try {
    const entries = readdirSync(sgDir, { withFileTypes: true })
    const guids: Array<{ guid: string; mtimeMs: number }> = []
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const matched = SG_FILE_PATTERN.exec(entry.name)
      if (!matched) continue
      try {
        const stat = statSync(join(sgDir, entry.name))
        if (!stat.isFile() || stat.mtimeMs + PROCESS_TOLERANCE_MS < gameStartedAtMs) continue
        guids.push({ guid: matched[1], mtimeMs: stat.mtimeMs })
      } catch {
        // 文件被游戏改的时候可能刚好 stat 不到，下一轮再看
      }
    }
    return guids.sort((a, b) => b.mtimeMs - a.mtimeMs).map((item) => item.guid)
  } catch {
    return []
  }
}

/** 与 TNT 一致：看 logs 根目录 + 最近 3 个日期子目录 */
function recentLogFiles(roleDir: string): string[] {
  const logsDir = join(roleDir, 'logs')
  try {
    const stat = lstatSync(logsDir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return []
  } catch {
    return []
  }

  let dirs: string[]
  try {
    const entries = readdirSync(logsDir, { withFileTypes: true })
    const subdirs = entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, 'en-US'))
      .slice(0, 3)
    dirs = [logsDir, ...subdirs.map((name) => join(logsDir, name))]
  } catch {
    return []
  }

  const files: string[] = []
  for (const dir of dirs) {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink() || !MY_LOG_PATTERN.test(entry.name)) continue
        files.push(join(dir, entry.name))
      }
    } catch {
      // 子目录可能在游戏写入时消失，跳过
    }
  }
  return files
}

function fileCreatedMs(stat: { birthtimeMs: number; ctimeMs: number }): number {
  return Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.ctimeMs
}

function readTailContainsRelease(file: string): boolean {
  const fd = openSync(file, 'r')
  try {
    const stat = statSync(file)
    if (stat.size <= 0 || stat.size > MAX_LOG_BYTES) return false
    const buffer = Buffer.allocUnsafe(stat.size)
    readSync(fd, buffer, 0, stat.size, 0)
    return buffer.includes(RELEASE_MARKER)
  } finally {
    closeSync(fd)
  }
}

interface RoleSessionLog {
  file: string
  createdAtMs: number
  activityAtMs: number
  released: boolean
}

/** 找该角色在本次游戏进程里创建的最新 MY 日志 */
export function findRoleSessionLog(roleDir: string, gameStartedAtMs: number): RoleSessionLog | null {
  const candidates: Array<{ file: string; createdAtMs: number; activityAtMs: number }> = []
  for (const file of recentLogFiles(roleDir)) {
    try {
      const stat = statSync(file)
      const createdAtMs = fileCreatedMs(stat)
      if (gameStartedAtMs > 0 && createdAtMs + PROCESS_TOLERANCE_MS < gameStartedAtMs) continue
      candidates.push({ file, createdAtMs, activityAtMs: stat.mtimeMs })
    } catch {
      // 读不到就跳过，不影响其他角色
    }
  }
  if (candidates.length === 0) return null
  candidates.sort((a, b) => b.createdAtMs - a.createdAtMs)
  const latest = candidates[0]
  let released = false
  try {
    released = readTailContainsRelease(latest.file)
  } catch {
    released = false
  }
  return { ...latest, released }
}

/** 扫描所有在本进程生命周期内留下证据的角色 */
export function scanRoleEvidence(dataDir: string, gameStartedAtMs: number): RoleEvidence[] {
  const guids = listSgRoleGuids(sgDataDirOf(dataDir), gameStartedAtMs)
  const evidences: RoleEvidence[] = []
  for (const guid of guids) {
    const roleDir = join(dataDir, `${guid}@zhcn_hd`)
    try {
      if (!existsSync(roleDir)) continue
      const info = readRoleInfo(roleDir)
      if (!info || info.uid !== guid || info.edition !== 'zhcn_hd') continue
      const log = findRoleSessionLog(roleDir, gameStartedAtMs)
      if (!log) continue
      let activityAtMs = log.activityAtMs
      try {
        const gkp = join(roleDir, 'userdata', 'gkp', 'current.gkp.jx3dat')
        if (existsSync(gkp)) activityAtMs = Math.max(activityAtMs, statSync(gkp).mtimeMs)
      } catch {
        // 没有 current.gkp 就只用日志时间
      }
      evidences.push({
        guid,
        roleDir,
        name: info.name,
        server: info.server || '未知',
        sessionStartedAtMs: log.createdAtMs,
        activityAtMs,
        releasedAtMs: log.released ? log.activityAtMs : null
      })
    } catch {
      // 解析任何角色失败都只跳过这一个
    }
  }
  return evidences
}

/** 未释放的角色里取最近活动的那个；全部已释放返回 null */
export function pickCurrentRoleEvidence(evidences: RoleEvidence[]): RoleEvidence | null {
  const alive = evidences.filter((item) => item.releasedAtMs === null)
  if (alive.length === 0) return null
  return alive.reduce((latest, item) => (item.activityAtMs > latest.activityAtMs ? item : latest), alive[0])
}