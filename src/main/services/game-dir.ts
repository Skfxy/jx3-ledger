import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { GKP_CURRENT_FILE, GKP_SUBDIR, MY_DATA_DIR_NAME } from '@shared/constants'
import type { CheckLevel, GameDirCheck, GameDirCheckId, GameDirInspection } from '@shared/types'
import { parseGkpFile } from '@main/services/gkp-parse'

/**
 * 游戏目录检查器：定位 MY#DATA + 五项校验。
 *
 * 三条铁律（违反即返工，见 AGENTS.md）：
 * - 只读：这里只有 stat / readdir / read / access(W_OK)，绝不写、不改名、不删除
 * - 不跨盘：只在用户选中的目录及其上 2 层里找，不扫盘、不查注册表
 * - 不猜：命不中就明说"这里不是剑网三的游戏目录"，绝不拿一个猜测结果当结论
 *
 * 纯 node 模块，不依赖 electron，假目录树即可单测。
 */

const GKP_SEGMENTS = GKP_SUBDIR.split('/')

/** 已知的 MY#DATA 相对路径形态，按常见程度排序 */
const KNOWN_SHAPES: string[][] = [
  [],
  ['interface'],
  ['bin', 'zhcn_hd', 'interface'],
  ['bin', 'zhcn', 'interface'],
  ['zhcn_hd', 'interface'],
  ['zhcn', 'interface']
]

/** 兜底遍历的总目录预算：防止用户选了 C:\ 之后一路扫下去 */
const SEARCH_BUDGET = 300

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function safeReadDir(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true })
  } catch {
    return []
  }
}

/** 存在 + 能列目录，才算"可读"。权限不足时 readdir 会抛 EACCES */
function isReadableDir(path: string): boolean {
  if (!isDirectory(path)) return false
  try {
    readdirSync(path)
    return true
  } catch {
    return false
  }
}

function knownMyData(base: string): string | null {
  for (const shape of KNOWN_SHAPES) {
    const candidate = join(base, ...shape, MY_DATA_DIR_NAME)
    if (isDirectory(candidate)) return candidate
  }
  return null
}

/**
 * `bin/<客户端>/interface/MY#DATA` 这一层不写死名字：
 * 正式服有旗舰（zhcn_hd）与无界两个客户端，将来还可能再改，
 * 所以只认"bin 下一层 + interface"这个形状，不认具体目录名。
 */
function wildcardMyData(base: string): string | null {
  const binDir = join(base, 'bin')
  if (!isDirectory(binDir)) return null
  for (const entry of safeReadDir(binDir)) {
    if (!entry.isDirectory()) continue
    const candidate = join(binDir, entry.name, 'interface', MY_DATA_DIR_NAME)
    if (isDirectory(candidate)) return candidate
  }
  return null
}

/**
 * 兜底：在 base 下深度 ≤2 找名为 MY#DATA 的目录。
 * 先同层扫完再下钻，命中就返回，访问量由 budget 兜住。
 */
function searchMyData(base: string, budget = { left: SEARCH_BUDGET }): string | null {
  if (!isDirectory(base)) return null

  const queue: Array<{ dir: string; depth: number }> = [{ dir: base, depth: 0 }]
  while (queue.length > 0 && budget.left > 0) {
    const current = queue.shift()
    if (!current) break
    budget.left -= 1

    const entries = safeReadDir(current.dir)
    const hit = entries.find(
      (entry) => entry.isDirectory() && entry.name.toLowerCase() === MY_DATA_DIR_NAME.toLowerCase()
    )
    if (hit) return join(current.dir, hit.name)

    if (current.depth >= 2) continue
    for (const entry of entries) {
      if (entry.isDirectory()) queue.push({ dir: join(current.dir, entry.name), depth: current.depth + 1 })
    }
  }
  return null
}

/**
 * 在所选目录的"上下 2 层"内定位 MY#DATA。
 * 玩家可能选中游戏根目录、bin、interface 甚至 MY#DATA 本身，四种都要认。
 */
export function locateMyData(root: string): string | null {
  const bases: string[] = []
  let cursor = resolve(root)
  for (let level = 0; level < 3; level += 1) {
    bases.push(cursor)
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }

  for (const base of bases) {
    const hit = knownMyData(base)
    if (hit) return hit
  }
  for (const base of bases) {
    const hit = wildcardMyData(base)
    if (hit) return hit
  }
  for (const base of bases) {
    const hit = searchMyData(base)
    if (hit) return hit
  }
  return null
}

/** MY#DATA 下的角色目录（纯目录，按名字排序保证结果稳定） */
export function listCharacterDirs(dataDir: string): string[] {
  return safeReadDir(dataDir)
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
}

/** 目录里的一层子目录名，按名字排序 */
function listSubdirs(dir: string, limit: number): string[] {
  return safeReadDir(dir)
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
    .slice(0, limit)
}

/** 单个账号层目录下最多下钻多少个子目录，防止异常目录把扫描拖长 */
const NESTED_SCAN_LIMIT = 200

/** 一个真正存放记录的角色数据目录 */
export interface CharDataDir {
  /** 相对 MY#DATA 的路径，如 `198158383609986661@zhcn_hd/素霏` */
  label: string
  /** 该目录的绝对路径（其下就是 userdata/gkp） */
  path: string
}

/**
 * 找出所有"其下有 userdata/gkp"的目录。
 *
 * 旧实现只认 MY#DATA 的直接子目录 `<角色>/userdata/gkp`，但真机报告显示
 * 真实结构有两种并存：`<区服>@<客户端>/userdata/gkp` 与
 * `<UID>@<客户端>/<角色名>/userdata/gkp`（账号层多一层）。
 * 这里不猜命名规则，只认"这个目录里确实有 userdata/gkp"这个事实，一层不够就再看一层。
 */
export function listCharDataDirs(dataDir: string): CharDataDir[] {
  const result: CharDataDir[] = []

  for (const level1 of listCharacterDirs(dataDir)) {
    const first = join(dataDir, level1)
    if (isDirectory(join(first, ...GKP_SEGMENTS))) {
      result.push({ label: level1, path: first })
      continue
    }

    for (const level2 of listSubdirs(first, NESTED_SCAN_LIMIT)) {
      const second = join(first, level2)
      if (isDirectory(join(second, ...GKP_SEGMENTS))) {
        result.push({ label: `${level1}/${level2}`, path: second })
      }
    }
  }

  return result
}

/** userdata/gkp 下的一份记录文件，带上它属于哪个角色目录 */
export interface GkpFile {
  owner: string
  name: string
  path: string
}

/** 所有角色目录下的 .jx3dat（含 current 与归档） */
export function collectGkpFiles(dataDir: string): GkpFile[] {
  const files: GkpFile[] = []
  for (const dir of listCharDataDirs(dataDir)) {
    const gkpDir = join(dir.path, ...GKP_SEGMENTS)
    for (const entry of safeReadDir(gkpDir)) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.jx3dat')) {
        files.push({ owner: dir.label, name: entry.name, path: join(gkpDir, entry.name) })
      }
    }
  }
  return files
}

/** 单份记录最多读这么多字节做样本解析；正常金团文件是 KB 级，超了就不当样本 */
const SAMPLE_MAX_BYTES = 8 * 1024 * 1024

/** 样本最多试几份：目录里可能有一千多份归档，逐份解析会把向导拖住 */
const SAMPLE_LIMIT = 5

/**
 * 从角色目录标签里取角色名，给 `raid_accounts.character_name` 用。
 *
 * 真机标签有两种：`198158383609986661@zhcn_hd/素霏`（账号层 + 角色）与
 * `一坨稀粑粑@隐归`（角色带改名后缀）。取最后一段，再按 `@` 切：
 * `@` 前是纯数字（账号 UID）就取 `@` 后，否则取 `@` 前。
 */
/** 客户端标识，出现在 `@` 后面；它不是角色名 */
const CLIENT_TAGS = new Set(['zhcn_hd', 'zhcn_bd', 'zhcn', 'intl', 'origin'])

export function characterNameOf(label: string): string {
  const last = label.split('/').filter(Boolean).pop() ?? ''
  const at = last.lastIndexOf('@')
  if (at <= 0) return last
  const head = last.slice(0, at)
  const tail = last.slice(at + 1)
  if (/^\d{5,}$/.test(head)) {
    // 真机 my#data 下就是 `198158383609986661@zhcn_hd`，没有角色名那一层。
    // 直接取 tail 会让二十几个角色全叫 zhcn_hd、账目互相污染；
    // 退一步用 ID 尾号当名字——不完美，但至少彼此分得开。
    if (!tail || CLIENT_TAGS.has(tail.toLowerCase())) return `角色 ${head.slice(-6)}`
    return tail
  }
  return head
}

function safeMtime(file: string): number {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}

/**
 * 挑出最近几份归档当解析样本。
 * 跳过 current（游戏随时在写）与超大文件（不是金团记录，读了也白读）。
 */
function pickParseSamples(files: GkpFile[], limit = SAMPLE_LIMIT): GkpFile[] {
  return files
    .filter((file) => file.name !== GKP_CURRENT_FILE)
    .filter((file) => {
      try {
        return statSync(file.path).size <= SAMPLE_MAX_BYTES
      } catch {
        return false
      }
    })
    .map((file) => ({ file, mtime: safeMtime(file.path) }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((item) => item.file)
}

function buildCheck(
  id: GameDirCheckId,
  level: CheckLevel,
  label: string,
  passed: boolean,
  message?: string
): GameDirCheck {
  return passed ? { id, level, label, passed } : { id, level, label, passed, message }
}

/** 五项校验 + 定位，一次算完交给调用方（向导 / 保存 / 设置页） */
export function inspectGameDir(root: string): GameDirInspection {
  const target = resolve(root)
  const dataDir = locateMyData(target)

  const readable = isReadableDir(target)
  const charDataDirs = dataDir ? listCharDataDirs(dataDir) : []
  const recordFiles = dataDir ? collectGkpFiles(dataDir) : []
  // 进行中的 current 不算"一场记录"，只拿来当"能不能读"的样本
  const archiveCount = recordFiles.filter((file) => file.name !== GKP_CURRENT_FILE).length
  const sampleChecks = pickParseSamples(recordFiles).map((file) =>
    parseGkpFile(file.path, { character: characterNameOf(file.owner) })
  )
  const parsedSample = sampleChecks.find((result) => result.ok)
  const lastFailure = [...sampleChecks].reverse().find((result) => !result.ok)
  const treeWritable = dataDir ? canAccessWrite(dataDir) : false

  const checks: GameDirCheck[] = [
    buildCheck(
      'readable',
      'hard',
      '目录存在且可读',
      readable,
      '目录不存在或无访问权限'
    ),
    buildCheck(
      'my-data',
      'hard',
      `两层内存在 ${MY_DATA_DIR_NAME}`,
      dataDir !== null,
      '这里不是剑网三的游戏目录，请选择包含 bin 的那一层'
    ),
    buildCheck(
      'character-data',
      'hard',
      `至少一个角色目录含 ${GKP_SUBDIR}`,
      charDataDirs.length > 0,
      '没找到茗伊插件数据，请确认已安装茗伊插件并至少登录过一次游戏'
    ),
    buildCheck(
      'sample-parse',
      'soft',
      '至少一条归档能解析成金团表',
      parsedSample !== undefined,
      archiveCount === 0
        ? '数据目录里还没有归档记录，打过一场本之后才会有'
        : `最近 ${sampleChecks.length} 份归档都解析失败（${lastFailure?.ok === false ? lastFailure.message : '未知原因'}）`
    ),
    buildCheck(
      'tree-writable',
      'soft',
      '目录可写（非只读挂载）',
      treeWritable,
      '检测到只读目录，自动记账将不可用'
    )
  ]

  const canSave = checks.filter((check) => check.level === 'hard').every((check) => check.passed)
  const failed = checks.find((check) => !check.passed)

  const message = canSave
    ? `已定位到 ${dataDir}，找到 ${charDataDirs.length} 个角色数据目录、${archiveCount} 份金团记录`
    : (failed?.message ?? '目录检查未通过')

  return {
    dataDir,
    characterCount: charDataDirs.length,
    recordCount: archiveCount,
    checks,
    canSave,
    message
  }
}

/** 只读场景下的"可写"判断：只查权限位，不落任何东西 */
function canAccessWrite(path: string): boolean {
  try {
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 启动复检：只 stat，不遍历、不解析（E01-S3）。
 * 目录被改名、移动硬盘被拔、游戏重装都会让它返回 false。
 */
export function isGameDirAlive(dir: { root: string; dataDir?: string }): boolean {
  if (!isDirectory(dir.root)) return false
  if (dir.dataDir !== undefined && !isDirectory(dir.dataDir)) return false
  return true
}
