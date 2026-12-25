import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import type { Dirent, Stats } from 'node:fs'
import { join } from 'node:path'
import { APP_DISPLAY_NAME, MY_DATA_DIR_NAME } from '@shared/constants'
import { presenceDbPath } from '@main/services/character-presence'
import { readRoleInfo } from '@main/services/current-role'
import { listRoleDataDirs } from '@main/services/game-dir'

/**
 * 环境检测报告：按当前功能导出排查信息。
 *
 * 当前记账依赖：MY#DATA 角色目录、角色聊天记录库（chat_log）、金币快照 userdata.db，
 * 以及角色统计/战斗日志等心法辅助数据。报告只做只读检查，写到应用自己的 reports 目录。
 * 纯 node 模块，不依赖 electron，假目录树即可单测。
 */

/** 目录树最多铺这么多行，防止角色多的用户生成一份几千行的报告 */
const MAX_TREE_ENTRIES = 200
/** 树最多往下 4 层：账号 / userdata / chat_log / 文件 */
const MAX_TREE_DEPTH = 4
/** 角色明细最多逐条列出多少个，其余只给计数 */
const MAX_ROLE_ROWS = 20
/** 聊天库明细最多列最近多少个 */
const MAX_CHAT_FILE_ROWS = 10

interface ChatFileInfo {
  roleLabel: string
  roleName: string
  name: string
  size: number
  mtimeMs: number
}

interface RoleSummary {
  label: string
  name: string | null
  server: string
  readableInfo: boolean
  chatFiles: ChatFileInfo[]
  latestChat: ChatFileInfo | null
  snapshot: { size: number; mtimeMs: number } | null
  combatLogCount: number
}

export interface EnvReportInput {
  /** 用户配置的游戏根目录 */
  root: string
  /** 定位到的 MY#DATA；没定位到传 null，报告照样出，只是内容变少 */
  dataDir: string | null
  appVersion: string
  now: Date
  /** 应用数据目录（日志、报告所在） */
  appDataDir?: string
  /** 采集层状态原值（unconfigured / idle / watching / raid_active） */
  collectorState?: string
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

function collectChatFiles(roleDir: string, roleLabel: string, roleName: string): ChatFileInfo[] {
  const chatDir = join(roleDir, 'userdata', 'chat_log')
  return entriesOf(chatDir)
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.db'))
    .map((entry) => {
      const info = statOf(join(chatDir, entry.name))
      if (!info) return null
      return {
        roleLabel,
        roleName,
        name: entry.name,
        size: info.size,
        mtimeMs: info.mtimeMs
      }
    })
    .filter((item): item is ChatFileInfo => item !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
}

function inspectRole(role: { label: string; path: string }): RoleSummary {
  const info = readRoleInfo(role.path)
  const name = info?.name ?? null
  const roleName = name ?? role.label
  const chatFiles = collectChatFiles(role.path, role.label, roleName)
  const snapshotInfo = statOf(join(role.path, 'userdata', 'userdata.db'))
  const combatLogDir = join(role.path, 'userdata', 'combat_logs')
  const combatLogCount = entriesOf(combatLogDir).filter(
    (entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jcl')
  ).length

  return {
    label: role.label,
    name,
    server: info?.server ?? '',
    readableInfo: info !== null,
    chatFiles,
    latestChat: chatFiles[0] ?? null,
    snapshot:
      snapshotInfo && snapshotInfo.isFile()
        ? { size: snapshotInfo.size, mtimeMs: snapshotInfo.mtimeMs }
        : null,
    combatLogCount
  }
}

const COLLECTOR_STATE_TEXT: Record<string, string> = {
  unconfigured: '未配置（没有可监听的数据目录）',
  idle: '待机（配置在，但监听没挂上）',
  watching: '监听中',
  raid_active: '正在记账'
}

export async function buildEnvReport(input: EnvReportInput): Promise<EnvReport> {
  const { root, dataDir, appVersion, now, appDataDir, collectorState } = input
  const roleDirs = dataDir ? listRoleDataDirs(dataDir) : []
  const roles = dataDir ? roleDirs.map((role) => inspectRole(role)) : []
  const chatFiles = roles
    .flatMap((role) => role.chatFiles)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  const lines: string[] = []
  const push = (...items: string[]): void => {
    lines.push(...items)
  }

  push(`${APP_DISPLAY_NAME} · 环境检测报告`, '='.repeat(48))
  push(`生成时间：${fmtTime(now)}`)
  push(`应用版本：${appVersion} / ${process.platform} ${process.arch} / node ${process.versions.node}`)
  push('说明：报告会原样写出角色目录名（可能含账号 ID 与区服），发给别人之前可以先把角色名替换掉。')
  push('')

  push(
    `【1】配置与定位`,
    `所选目录：${root}`,
    `定位结果：${dataDir ?? `未定位到 ${MY_DATA_DIR_NAME}`}`,
    `目录存活：${isDir(root) ? '是' : '否'}`
  )
  if (dataDir) {
    // 用 dataDir 反推出客户端层，避免硬编码 zhcn_hd / 无界目录名
    const segments = dataDir.split(/[\\/]/)
    const binIndex = segments.lastIndexOf('bin')
    const client = binIndex >= 0 ? (segments[binIndex + 1] ?? '未知') : '（不在 bin 下）'
    push(`客户端层：${client}`, `层级：${segments.slice(Math.max(0, binIndex)).join(' / ') || dataDir}`)
  }
  if (appDataDir) {
    push(`应用数据目录：${appDataDir}`, '  子目录：logs\\ 错误日志 · reports\\ 检测报告')
  }
  push(`采集状态：${COLLECTOR_STATE_TEXT[collectorState ?? ''] ?? (collectorState || '未知')}`)
  push('')

  push(`【2】目录树（从 ${MY_DATA_DIR_NAME} 往下 ${MAX_TREE_DEPTH} 层，最多 ${MAX_TREE_ENTRIES} 项）`)
  if (dataDir) push(...renderTree(dataDir))
  else push(`（未定位到 ${MY_DATA_DIR_NAME}，无目录树）`)
  push('')

  push(`【3】角色数据目录（${roles.length} 个）`)
  if (!dataDir) {
    push(`未定位到 ${MY_DATA_DIR_NAME}`)
  } else if (roles.length === 0) {
    push('没有找到含 info.jx3dat 或 userdata/chat_log 的角色目录')
  } else {
    for (const role of roles.slice(0, MAX_ROLE_ROWS)) {
      const display = role.name ? `${role.name}（${role.server || '未知区服'}）` : role.label
      const chatPart = role.latestChat
        ? `聊天库 ${role.chatFiles.length} 个，最新 ${role.latestChat.name}（${fmtSize(role.latestChat.size)}，${fmtTime(new Date(role.latestChat.mtimeMs))}）`
        : '聊天库 0 个'
      const snapshotPart = role.snapshot
        ? `userdata.db（${fmtSize(role.snapshot.size)}，${fmtTime(new Date(role.snapshot.mtimeMs))}）`
        : '无 userdata.db'
      push(
        `- ${display} [${role.label}]：info.jx3dat ${role.readableInfo ? '可读' : '缺失/未识别'}；${chatPart}；金币快照 ${snapshotPart}；战斗日志 ${role.combatLogCount} 个`
      )
    }
    if (roles.length > MAX_ROLE_ROWS) {
      push(`… 其余 ${roles.length - MAX_ROLE_ROWS} 个角色未展开`)
    }
  }
  push('')

  push(`【4】聊天记录库（共 ${chatFiles.length} 个，按最后写入时间排序）`)
  if (chatFiles.length === 0) {
    push('没有找到 userdata/chat_log 下的 .db 文件')
  } else {
    for (const file of chatFiles.slice(0, MAX_CHAT_FILE_ROWS)) {
      push(
        `- ${file.roleName} / ${file.name}：${fmtSize(file.size)}，最后写入 ${fmtTime(new Date(file.mtimeMs))}`
      )
    }
    if (chatFiles.length > MAX_CHAT_FILE_ROWS) {
      push(`… 其余 ${chatFiles.length - MAX_CHAT_FILE_ROWS} 个聊天库未展开`)
    }
  }
  push('')

  push('【5】记账辅助数据')
  const presenceDb = dataDir ? presenceDbPath(dataDir) : null
  push(`账号级角色统计库：${presenceDb ?? '无（未找到 dungeon_stat.v3.db）'}`)
  push(`info.jx3dat 可读角色：${roles.filter((role) => role.readableInfo).length} / ${roles.length}`)
  push(`有聊天记录库的角色：${roles.filter((role) => role.chatFiles.length > 0).length} / ${roles.length}`)
  push(`有金币快照（userdata.db）的角色：${roles.filter((role) => role.snapshot !== null).length} / ${roles.length}`)
  push(`战斗日志（.jcl）总数：${roles.reduce((sum, role) => sum + role.combatLogCount, 0)}`)

  const text = lines.join('\n')
  const summary =
    `角色数据目录 ${roles.length} 个、聊天记录库 ${chatFiles.length} 个；` +
    `${dataDir ? `已定位 ${MY_DATA_DIR_NAME}` : `未定位到 ${MY_DATA_DIR_NAME}`}；` +
    `采集状态：${COLLECTOR_STATE_TEXT[collectorState ?? ''] ?? (collectorState || '未知')}`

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