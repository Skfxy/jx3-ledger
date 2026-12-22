import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import type { Dirent, Stats } from 'node:fs'
import { join } from 'node:path'
import { APP_DISPLAY_NAME, GKP_CURRENT_FILE, GKP_SUBDIR, MY_DATA_DIR_NAME } from '@shared/constants'
import { collectGkpFiles, characterNameOf, listCharDataDirs, listCharacterDirs } from '@main/services/game-dir'
import { parseGkpFile } from '@main/services/gkp-parse'

/**
 * 环境检测报告（E01-S4）。
 *
 * 开发机没有游戏，`doc/data-format.md` §10 的六项信息只能靠用户在真机点一次导出来。
 * 所以这份报告不是"调试日志"，是产品功能：结构固定、可直接回填文档、能整段贴给我。
 *
 * 铁律：只 stat / readdir / read，绝不写游戏目录（报告写到应用自己的 reports 目录）。
 * 纯 node 模块，不依赖 electron，假目录树即可单测。
 */

/** 目录树最多铺这么多行，防止角色多的用户生成一份几千行的报告 */
const MAX_TREE_ENTRIES = 200
/** 树最多往下 4 层：角色 / userdata / gkp / 文件 */
const MAX_TREE_DEPTH = 4
/** 样本嗅探上限，跟校验那边保持一致 */
const SAMPLE_MAX_BYTES = 8 * 1024 * 1024
/** current.gkp 的写入频率采样窗口与间隔 */
const SAMPLE_WINDOW_MS = 8000
const SAMPLE_INTERVAL_MS = 1000
/** current.gkp 超过这么久没动过，就认为游戏没在记账，采样没有意义 */
const STALE_MS = 120_000
/** 报告正文里"文件头"展示多少字符 */
const HEAD_CHARS = 300

interface FileInfo {
  character: string
  name: string
  path: string
  size: number
  mtimeMs: number
}

export interface EnvReportInput {
  /** 用户配置的游戏根目录 */
  root: string
  /** 定位到的 MY#DATA；没定位到传 null，报告照样出，只是内容变少 */
  dataDir: string | null
  appVersion: string
  now: Date
  /** 应用数据目录（日志、报告、快照所在）；传了就写进第【1】节，省得用户去安装目录里找 */
  appDataDir?: string
  /** 采集层状态原值（unconfigured / idle / watching / raid_active） */
  collectorState?: string
  /** 采样窗口；传 0 表示不采样（测试用） */
  sampleWindowMs?: number
  sampleIntervalMs?: number
}

export interface EnvReport {
  text: string
  /** 一句话摘要，界面直接展示 */
  summary: string
  generatedAt: string
}

function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

function statOf(path: string): Stats | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

function isDir(path: string): boolean {
  return statOf(path)?.isDirectory() ?? false
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function fmtTime(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 目录树：目录在前、同类按名字排，超出预算就在末尾写明截断 */
function renderTree(root: string, maxDepth = MAX_TREE_DEPTH): string[] {
  const lines: string[] = []
  let budget = MAX_TREE_ENTRIES
  let truncated = false

  const walk = (dir: string, depth: number, prefix: string): void => {
    if (depth > maxDepth) return
    const entries = entriesOf(dir).sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name, 'zh-CN')
    })

    entries.forEach((entry, index) => {
      if (budget <= 0) {
        truncated = true
        return
      }
      budget -= 1
      const last = index === entries.length - 1
      const branch = last ? '└─ ' : '├─ '
      const childPrefix = prefix + (last ? '   ' : '│  ')
      if (entry.isDirectory()) {
        lines.push(`${prefix}${branch}${entry.name}/`)
        if (depth < maxDepth) walk(join(dir, entry.name), depth + 1, childPrefix)
      } else {
        const info = statOf(join(dir, entry.name))
        const size = info ? `  ${fmtSize(info.size)}` : ''
        lines.push(`${prefix}${branch}${entry.name}${size}`)
      }
    })
  }

  walk(root, 1, '')
  if (truncated) lines.push(`… 已截断（上限 ${MAX_TREE_ENTRIES} 项）`)
  return lines
}

/** 各角色 userdata/gkp 下的 .jx3dat，附带大小与 mtime（支持账号层多一层的结构） */
function collectRecordFiles(dataDir: string): FileInfo[] {
  const result: FileInfo[] = []
  for (const file of collectGkpFiles(dataDir)) {
    const info = statOf(file.path)
    if (!info) continue
    result.push({
      character: file.owner,
      name: file.name,
      path: file.path,
      size: info.size,
      mtimeMs: info.mtimeMs
    })
  }
  return result.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/** 只读文件头，超过上限直接不读——报告不需要大文件 */
function readHead(path: string, bytes = SAMPLE_MAX_BYTES): string | null {
  const info = statOf(path)
  if (!info || !info.isFile() || info.size > bytes) return null
  try {
    return new TextDecoder('gbk').decode(readFileSync(path))
  } catch {
    return null
  }
}

/** 解析样本只跑一次，第【6】节与第【8】节的清单共用结果 */
function parseSampleCount(lines: string[]): number {
  return lines.filter((line) => line.includes('→ 容器=')).length
}

interface FieldScan {
  /** `["键"]` 形式的键 */
  bracketKeys: string[]
  /** `键 =` 形式的键 */
  bareKeys: string[]
  /** `GKP_` 开头的标识符及次数 */
  gkpTokens: Array<{ token: string; count: number }>
  /** 像不像 Lua 表 */
  luaLike: boolean
  /** 以 `[` 索引出现的数字键个数，用于判断条目是不是数组式 */
  numericIndexCount: number
}

/** 只做浅层键名扫描，不做真解析；真解析在 E01-S6 */
function scanFields(text: string): FieldScan {
  const uniq = (list: string[]): string[] => Array.from(new Set(list)).sort((a, b) => a.localeCompare(b, 'zh-CN'))

  const bracketKeys = uniq(
    Array.from(text.matchAll(/\["([^"\n]{1,40})"\]/g), (match) => match[1]).filter(
      (key): key is string => typeof key === 'string'
    )
  )
  const bareKeys = uniq(
    Array.from(text.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]{1,30})\s*=/gm), (match) => match[1]).filter(
      (key): key is string => typeof key === 'string'
    )
  )

  const counter = new Map<string, number>()
  for (const match of text.matchAll(/GKP_[A-Za-z0-9_]+/g)) {
    counter.set(match[0], (counter.get(match[0]) ?? 0) + 1)
  }
  const gkpTokens = Array.from(counter, ([token, count]) => ({ token, count })).sort(
    (a, b) => b.count - a.count
  )

  return {
    bracketKeys,
    bareKeys,
    gkpTokens,
    luaLike: text.replace(/^\uFEFF/, '').trimStart().startsWith('return') || text.includes('GKP_'),
    numericIndexCount: (text.match(/\[\d+\]/g) ?? []).length
  }
}

/** 形如 `数字` 或 `数字@客户端`：真机上账号层就是这种 */
const UID_DIR_RE = /^\d{5,}(@[A-Za-z0-9_]+)?$/
/** 目录名的 @ 后缀（真机上是客户端标识，如 @zhcn_hd） */
const AT_SUFFIX_RE = /@([A-Za-z0-9_]+)$/

function preview(list: string[], count = 3): string {
  return list.slice(0, count).join('、') || '无'
}

/**
 * 角色目录命名（OQ-7 #1）。
 *
 * 旧版直接把结论写成「区服@角色名」，真机报告证明这是错的：
 * 一级目录是「<区服 或 账号UID>@<客户端>」，角色名在账号层下一层。
 * 所以这里只输出统计事实，结论按实际形态分支，不再套模板。
 */
function analyzeNaming(dataDir: string, characterDirs: string[]): string[] {
  const withAt = characterDirs.filter((name) => name.includes('@'))
  const noAt = characterDirs.filter((name) => !name.includes('@'))
  const uidLike = withAt.filter((name) => UID_DIR_RE.test(name))
  const clientLike = withAt.filter((name) => AT_SUFFIX_RE.test(name))
  const noneClientLike = withAt.filter((name) => !AT_SUFFIX_RE.test(name))
  const clients = Array.from(
    new Set(withAt.map((name) => AT_SUFFIX_RE.exec(name)?.[1]).filter((v): v is string => Boolean(v)))
  )
  const nested = listCharDataDirs(dataDir).filter((dir) => dir.label.includes('/'))

  const lines = [
    `${MY_DATA_DIR_NAME} 下一层目录：${characterDirs.length} 个`,
    `带 @ 后缀：${withAt.length} 个 / 不带：${noAt.length} 个`,
    `@ 后是客户端标识（zhcn_hd 之类）：${clientLike.length} 个${clients.length ? `，客户端：${clients.join('、')}` : ''}`
  ]
  if (noneClientLike.length > 0) {
    lines.push(`@ 后不是客户端标识：${noneClientLike.length} 个，样例：${preview(noneClientLike)}`)
  }

  if (uidLike.length > 0) {
    lines.push(`@ 前是账号数字：${uidLike.length} 个，样例：${preview(uidLike)}`)
    lines.push(
      nested.length > 0
        ? `结论：一级目录是「<区服 或 账号UID>@<客户端>」，不是角色名；角色在账号目录下一层（如 ${nested[0]?.label}/${GKP_SUBDIR}）`
        : `结论：一级目录是「<区服 或 账号UID>@<客户端>」，未在其下再发现角色层`
    )
  } else if (clientLike.length > 0) {
    lines.push(`样例：${preview(clientLike)}`)
    lines.push(`结论：一级目录形如「区服@客户端」，角色目录就在它下面（${GKP_SUBDIR}）`)
  } else {
    lines.push(`样例：${preview(characterDirs)}`)
    lines.push('结论：未见客户端后缀，一级目录名里的 @ 前更像区服、@ 后是角色名')
  }

  return lines
}

/**
 * 账号 UID 层（OQ-7 #2）。
 *
 * 旧版只认「纯数字目录」，真机上账号层是 `198158383609986661@zhcn_hd` 这种带客户端后缀的，
 * 于是漏判成"无 UID 层"。这里按「数字 + 可选 @客户端」识别，并把角色目录的位置一并写清楚。
 */
function analyzeUidLayer(dataDir: string, characterDirs: string[]): string[] {
  const uidDirs = characterDirs.filter((name) => UID_DIR_RE.test(name))
  const plainUidDirs = uidDirs.filter((name) => !name.includes('@'))
  const charDataDirs = listCharDataDirs(dataDir)
  const nestedChars = charDataDirs.filter((dir) => dir.label.includes('/'))
  const topChars = charDataDirs.filter((dir) => !dir.label.includes('/'))

  const lines = [
    `账号层目录（<数字>@<客户端>）：${uidDirs.length} 个${uidDirs.length ? `，样例：${preview(uidDirs)}` : ''}`,
    `纯数字目录（无 @ 后缀）：${plainUidDirs.length} 个${plainUidDirs.length ? `，样例：${preview(plainUidDirs)}` : ''}`,
    `账号层下的角色目录（含 ${GKP_SUBDIR}）：${nestedChars.length} 个${
      nestedChars.length ? `，样例：${preview(nestedChars.map((dir) => dir.label))}` : ''
    }`,
    `直接位于 ${MY_DATA_DIR_NAME} 下的角色目录（含 ${GKP_SUBDIR}）：${topChars.length} 个${
      topChars.length ? `，样例：${preview(topChars.map((dir) => dir.label))}` : ''
    }`
  ]

  if (nestedChars.length > 0) {
    lines.push(
      `结论：存在账号 UID 层，真实路径形如 ${MY_DATA_DIR_NAME}/${nestedChars[0]?.label}/${GKP_SUBDIR}`
    )
  } else if (topChars.length > 0) {
    lines.push(`结论：未见账号 UID 层，角色目录直接位于 ${MY_DATA_DIR_NAME} 下`)
  } else {
    lines.push('结论：两处都没找到含 userdata/gkp 的角色目录')
  }

  return lines
}

interface SampleResult {
  changes: number
  minGapMs: number | null
  avgGapMs: number | null
  skipped: string | null
}

/**
 * 采样 current.gkp 的写入频率（OQ-7 #6）。
 * 只在文件"最近还在动"时才采——游戏没开时干等 8 秒没有任何意义。
 */
async function sampleWrites(
  file: string,
  windowMs: number,
  intervalMs: number,
  now: number
): Promise<SampleResult> {
  const first = statOf(file)
  if (!first) return { changes: 0, minGapMs: null, avgGapMs: null, skipped: '文件不存在' }
  if (windowMs <= 0) return { changes: 0, minGapMs: null, avgGapMs: null, skipped: '本次未采样' }
  if (now - first.mtimeMs > STALE_MS) {
    const minutes = Math.round((now - first.mtimeMs) / 60000)
    return {
      changes: 0,
      minGapMs: null,
      avgGapMs: null,
      skipped: `最近一次写入在 ${minutes} 分钟前，游戏可能没在记录，本次跳过采样`
    }
  }

  const marks: number[] = []
  const start = Date.now()
  let lastMtime = first.mtimeMs
  while (Date.now() - start < windowMs) {
    await delay(intervalMs)
    const info = statOf(file)
    if (!info) break
    if (info.mtimeMs !== lastMtime) {
      lastMtime = info.mtimeMs
      marks.push(Date.now() - start)
    }
  }

  const gaps = marks.slice(1).map((value, index) => value - marks[index]!)
  const minGapMs = gaps.length ? Math.min(...gaps) : null
  const avgGapMs = gaps.length ? Math.round(gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length) : null
  return { changes: marks.length, minGapMs, avgGapMs, skipped: null }
}

/** 心法痕迹（OQ-7 #5）：只按文件名找线索，不解析内容 */
function findSchoolTraces(dataDir: string, characterDirs: string[]): string[] {
  const clues: string[] = []
  for (const character of characterDirs.slice(0, 5)) {
    const userdata = join(dataDir, character, 'userdata')
    if (!isDir(userdata)) continue
    const subs = entriesOf(userdata)
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))
    clues.push(`${character}/userdata → ${subs.join('、') || '空'}`)
  }

  const hits: string[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > 3 || hits.length >= 10) return
    for (const entry of entriesOf(dir)) {
      if (hits.length >= 10) return
      if (entry.isDirectory()) {
        walk(join(dir, entry.name), depth + 1)
      } else if (/心法|xinf|force|school|menpai|school/i.test(entry.name)) {
        hits.push(join(dir, entry.name).replace(dataDir, '<MY#DATA>'))
      }
    }
  }
  walk(dataDir, 1)

  return [
    ...clues,
    hits.length ? `文件名含心法线索：${hits.join('、')}` : '文件名未出现心法相关线索（可能只在聊天/战斗统计文本内）'
  ]
}

const COLLECTOR_STATE_TEXT: Record<string, string> = {
  unconfigured: '未配置（没有可监听的数据目录）',
  idle: '待机（配置在，但监听没挂上）',
  watching: '监听中',
  raid_active: '正在记账'
}

/**
 * 生成报告。任何一段拿不到数据都不抛错，只在对应小节写明"未取到"，
 * 因为用户点这个按钮时环境本来就是"可能有问题"的状态。
 */
/**
 * 真解析最近几份归档，把「容器类型 / 场次 / 条数 / 降级字段」写进报告（E01-S6）。
 * 这一段是专门给"解析这块到底通不通"用的：用户不用开控制台，导出报告就能看出答案。
 */
function describeParseSamples(archives: FileInfo[], limit = 3): string[] {
  if (archives.length === 0) return ['没有归档文件，跳过（current 不进解析链路）']

  const lines: string[] = []
  for (const file of archives.slice(0, limit)) {
    const result = parseGkpFile(file.path, { character: characterNameOf(file.character) })
    if (!result.ok) {
      lines.push(`- ${file.name} → 失败（${result.reason}）：${result.message}`)
      continue
    }
    const { archive } = result
    lines.push(
      `- ${file.name} → 容器=${archive.container}，场次=${archive.dungeonName || '未知'}，` +
        `开始=${archive.startedAt ?? '未知'}，掉落=${archive.loot.length}/${archive.rawRecordCount}，` +
        `收支=${archive.accounts.length}/${archive.rawAccountCount}，警告=${archive.warnings.length}`
    )
    if (archive.warnings.length > 0) {
      const detail = archive.warnings
        .slice(0, 3)
        .map((item) => `${item.field}（${item.detail}）`)
        .join('；')
      lines.push(`  降级字段：${detail}`)
    }
  }
  return lines
}

export async function buildEnvReport(input: EnvReportInput): Promise<EnvReport> {
  const { root, dataDir, appVersion, now, appDataDir, collectorState } = input
  const windowMs = input.sampleWindowMs ?? SAMPLE_WINDOW_MS
  const intervalMs = input.sampleIntervalMs ?? SAMPLE_INTERVAL_MS
  const characterDirs = dataDir ? listCharacterDirs(dataDir) : []
  const charDataDirs = dataDir ? listCharDataDirs(dataDir) : []
  const files = dataDir ? collectRecordFiles(dataDir) : []
  const current = files.find((file) => file.name === GKP_CURRENT_FILE) ?? null
  const archives = files.filter((file) => file.name !== GKP_CURRENT_FILE)
  const sample = current ?? archives[0] ?? null
  const scanText = sample ? readHead(sample.path) : null
  const fields = scanText === null ? null : scanFields(scanText)

  const lines: string[] = []
  const push = (...items: string[]): void => {
    lines.push(...items)
  }

  push(`${APP_DISPLAY_NAME} · 环境检测报告`, '='.repeat(48))
  push(`生成时间：${fmtTime(now)}`)
  push(`应用版本：${appVersion} / ${process.platform} ${process.arch} / node ${process.versions.node}`)
  push('说明：报告会原样写出角色目录名（可能含账号 ID 与区服），发给别人之前可以先把角色名替换掉。')
  push('')

  push(`【1】配置与定位`, `所选目录：${root}`, `定位结果：${dataDir ?? '未定位到 MY#DATA'}`, `目录存活：${isDir(root) ? '是' : '否'}`)
  if (dataDir) {
    // 用 dataDir 反推出客户端层，避免硬编码 zhcn_hd / 无界目录名
    const segments = dataDir.split(/[\\/]/)
    const binIndex = segments.lastIndexOf('bin')
    const client = binIndex >= 0 ? (segments[binIndex + 1] ?? '未知') : '（不在 bin 下）'
    push(`客户端层：${client}`, `层级：${segments.slice(Math.max(0, binIndex)).join(' / ') || dataDir}`)
  }
  if (appDataDir) {
    // 真机反馈：测试者在安装目录里找 tmp / logs，找不到就以为没工作。这里直接写清楚。
    push(
      `应用数据目录：${appDataDir}`,
      `  logs\\ 错误日志 · reports\\ 检测报告 · tmp\\ 快照 · sources\\ 归档留档`
    )
  }
  push(`采集状态：${COLLECTOR_STATE_TEXT[collectorState ?? ''] ?? (collectorState || '未知')}`)
  push('')

  push(`【2】目录树（从 MY#DATA 往下 ${MAX_TREE_DEPTH} 层，最多 ${MAX_TREE_ENTRIES} 项）`)
  if (dataDir) push(...renderTree(dataDir))
  else push('（未定位到 MY#DATA，无目录树）')
  push('')

  push(`【3】角色目录命名 · OQ-7 #1`)
  if (dataDir) push(...analyzeNaming(dataDir, characterDirs))
  else push('未定位到 MY#DATA')
  push('')

  push(`【4】账号 UID 层 · OQ-7 #2`)
  if (dataDir) push(...analyzeUidLayer(dataDir, characterDirs))
  else push('未定位到 MY#DATA')
  push('')

  push(`【5】文件与写入频率 · OQ-7 #4 / #6`)
  push(`记录文件总数：${files.length}（current ${current ? 1 : 0} 个、归档 ${archives.length} 个）`)
  if (current) {
    push(
      `current.gkp.jx3dat：${fmtSize(current.size)}，最后写入 ${fmtTime(new Date(current.mtimeMs))}（${current.character}）`
    )
  } else {
    push('current.gkp.jx3dat：无')
  }
  push(
    `最新归档：${archives[0] ? `${archives[0].name}（${fmtSize(archives[0].size)}，${fmtTime(new Date(archives[0].mtimeMs))}）` : '无'}`
  )
  if (archives.length) {
    push(`归档文件名样例：${archives.slice(0, 5).map((file) => file.name).join('、')}`)
  }

  const sampling = current
    ? await sampleWrites(current.path, windowMs, intervalMs, now.getTime())
    : { changes: 0, minGapMs: null, avgGapMs: null, skipped: '没有 current.gkp.jx3dat，无法采样' }
  if (sampling.skipped) {
    push(`写入频率：${sampling.skipped}`)
  } else {
    push(
      `写入频率（采样 ${Math.round(windowMs / 1000)} 秒）：变化 ${sampling.changes} 次` +
        (sampling.minGapMs !== null ? `，最小间隔 ${sampling.minGapMs} ms，平均间隔 ${sampling.avgGapMs} ms` : '')
    )
  }
  push('')

  push(`【6】样本字段清单 · OQ-7 #3`)
  if (!sample) {
    push('没有可读样本')
  } else if (!scanText || !fields) {
    push(`样本 ${sample.name} 读不出来（超过 ${fmtSize(SAMPLE_MAX_BYTES)} 或读取失败）`)
  } else {
    push(`样本：${sample.name}（${fmtSize(sample.size)}，GBK 解码成功）`)
    push(`像不像 Lua 表：${fields.luaLike ? '是' : '否'}`)
    push(`["键"] 形式：${fields.bracketKeys.length} 个 → ${fields.bracketKeys.slice(0, 40).join('、') || '无'}`)
    push(`键 = 形式：${fields.bareKeys.length} 个 → ${fields.bareKeys.slice(0, 40).join('、') || '无'}`)
    push(`数字索引 [n]：${fields.numericIndexCount} 处`)
    push(
      `GKP_ 标识符：${fields.gkpTokens.length} 种 → ${fields.gkpTokens.slice(0, 10).map((item) => `${item.token}×${item.count}`).join('、') || '无'}`
    )
    push(`文件头 ${HEAD_CHARS} 字（可能含角色名/物品名）：`)
    push(scanText.slice(0, HEAD_CHARS).replace(/\r?\n/g, ' ⏎ '))
  }
  push('')
  push(`解析样本（E01-S6，最多试 3 份归档）`)
  const parseSampleLines = describeParseSamples(archives)
  push(...parseSampleLines)
  push('')

  push(`【7】心法痕迹 · OQ-7 #5`)
  if (dataDir) push(...findSchoolTraces(dataDir, characterDirs))
  else push('未定位到 MY#DATA')
  push('')

  push('【8】回填 doc/data-format.md §10 的清单')
  const hasPrefix = characterDirs.some((name) => name.includes('@'))
  const hasUidLayer = charDataDirs.some((dir) => dir.label.includes('/'))
  push(`- [${hasPrefix ? 'x' : ' '}] 角色目录真实命名（是否带 区服@ 前缀）→ 见【3】`)
  push(`- [${hasUidLayer ? 'x' : ' '}] 是否存在账号 UID 层 → 见【4】`)
  push(`- [${fields?.luaLike ? 'x' : ' '}] current.gkp 完整字段（是否含源码外字段）→ 见【6】`)
  push(`- [${archives.length ? 'x' : ' '}] 一次真实归档的确切文件名 → 见【5】`)
  push(`- [ ] 心法是否有本地落盘痕迹 → 见【7】，需人工确认`)
  push(`- [${sampling.changes > 0 ? 'x' : ' '}] current.gkp 写入频率 → 见【5】`)
  push(
    `- [${parseSampleCount(parseSampleLines) > 0 ? 'x' : ' '}] 落盘格式（text / kdata / binary）与能否解析 → 见【6】解析样本`
  )

  const text = lines.join('\n')
  const summary =
    `角色数据目录 ${charDataDirs.length} 个、归档 ${archives.length} 份；` +
    `${dataDir ? '已定位 MY#DATA' : '未定位到 MY#DATA'}；` +
    `写入采样 ${sampling.skipped ? sampling.skipped : `${sampling.changes} 次变化`}`

  return { text, summary, generatedAt: now.toISOString() }
}

/** 报告落在应用自己的数据目录，绝不写进游戏目录 */
export function saveEnvReport(baseDir: string, text: string, now: Date): string {
  const dir = join(baseDir, 'reports')
  mkdirSync(dir, { recursive: true })
  const name =
    `env-report-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.txt`
  const path = join(dir, name)
  writeFileSync(path, `\uFEFF${text}`, 'utf-8')
  return path
}
