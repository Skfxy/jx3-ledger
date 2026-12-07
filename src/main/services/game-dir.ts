import { accessSync, constants, readdirSync, readFileSync, statSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { GKP_CURRENT_FILE, GKP_SUBDIR, MY_DATA_DIR_NAME } from '@shared/constants'
import type { CheckLevel, GameDirCheck, GameDirCheckId, GameDirInspection } from '@shared/types'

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

function gkpDirOf(dataDir: string, character: string): string {
  return join(dataDir, character, ...GKP_SEGMENTS)
}

/** 各角色 gkp 目录下的 .jx3dat 文件（含 current 与归档） */
function listRecordFiles(dataDir: string): string[] {
  const files: string[] = []
  for (const character of listCharacterDirs(dataDir)) {
    const gkpDir = gkpDirOf(dataDir, character)
    if (!isDirectory(gkpDir)) continue
    for (const entry of safeReadDir(gkpDir)) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.jx3dat')) {
        files.push(join(gkpDir, entry.name))
      }
    }
  }
  return files
}

/** 单份记录最多读这么多字节做嗅探；正常金团文件是 KB 级，超了就不当样本 */
const SAMPLE_MAX_BYTES = 8 * 1024 * 1024

/**
 * 只判断"像不像一份插件数据"，不做真解析：
 * GBK 解码成功，且正文里出现 `return` 或 `GKP_` 这类 Lua 表特征。
 * 真正的字段解析留给 E01-S6，那时才引入 luadata。
 */
function looksLikeLuaTable(file: string): boolean {
  let raw: Buffer
  try {
    if (statSync(file).size > SAMPLE_MAX_BYTES) return false
    raw = readFileSync(file)
  } catch {
    return false
  }
  if (raw.byteLength === 0) return false

  const text = new TextDecoder('gbk').decode(raw)
  const stripped = text.replace(/^\uFEFF/, '').trimStart()
  return stripped.startsWith('return') || text.includes('GKP_')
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
  const characterDirs = dataDir ? listCharacterDirs(dataDir) : []
  const charactersWithGkp = dataDir
    ? characterDirs.filter((name) => isDirectory(gkpDirOf(dataDir, name)))
    : []
  const recordFiles = dataDir ? listRecordFiles(dataDir) : []
  // 进行中的 current 不算"一场记录"，只拿来当"能不能读"的样本
  const archiveCount = recordFiles.filter((file) => basename(file) !== GKP_CURRENT_FILE).length
  const sample = recordFiles.find((file) => looksLikeLuaTable(file))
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
      charactersWithGkp.length > 0,
      '没找到茗伊插件数据，请确认已安装茗伊插件并至少登录过一次游戏'
    ),
    buildCheck(
      'sample-parse',
      'soft',
      '至少一条记录能读成 Lua 表',
      sample !== undefined,
      recordFiles.length === 0
        ? '数据目录里还没有记录文件，打过一场本之后才会有'
        : '找到数据文件但读不出 Lua 表结构'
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
    ? `已定位到 ${dataDir}，找到 ${characterDirs.length} 个角色、${archiveCount} 个金团记录`
    : (failed?.message ?? '目录检查未通过')

  return {
    dataDir,
    characterCount: characterDirs.length,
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
