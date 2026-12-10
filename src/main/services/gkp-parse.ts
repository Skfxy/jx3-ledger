import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import iconv from 'iconv-lite'
import { isBinary, isKData, luadata, readBinary, readKData } from '@jx3box/jx3-luadata'

/**
 * 金团记录解析与归一化（E01-S6）。
 *
 * 真机推翻了「.jx3dat 一定是 GBK 纯文本」这个前提：current.gkp 只有 97 B，
 * GBK 解出来是乱码，不含 return / GKP_ 任何标识。落盘至少三种形态：
 *
 *   text    裸 Lua 表（GBK 文本，可能带 return 前缀）
 *   kdata   KD 头 + CRC + LZF 压缩 + 任意 payload
 *   binary  Lua 二进制序列化（第二代格式）
 *
 * 所以顺序是「先开盒、再解码」：先按字节头判容器，文本最后才走 GBK + luadata。
 * 猜错方向的代价不是报错，而是得到一份看似正常的乱码。
 *
 * 这一层是纯函数：不碰数据库、不碰文件系统（parseGkpFile 只负责读一次文件）。
 * 入库、幂等、事务属于 E01-S7。
 */

export type GkpContainer = 'text' | 'kdata' | 'binary'

export interface ParseWarning {
  /** 字段路径，如 `GKP_Record[3].nMoney` */
  field: string
  detail: string
  /** 原始值，便于排查 */
  raw?: string
}

export interface ParsedLoot {
  recordKey?: string
  itemName?: string
  /** 品质 1..5 */
  quality?: number
  /** 掉落来源 BOSS */
  sourceNpc?: string
  buyer?: string
  /** 恒为非负：负数成交价已转成 subsidy 类型 */
  price: number
  category: 'loot' | 'subsidy' | 'manual'
  /** 0 表示非物品的手动记录 */
  nUiId?: number
  occurredAt?: string
}

export type ParsedAccountKind = 'salary' | 'subsidy' | 'trade' | 'system' | 'manual'

export interface ParsedAccount {
  recordKey?: string
  /** 本场账本的主角（来自文件路径里的角色目录） */
  characterName: string
  /** 交易对方；'System' 表示系统收支 */
  counterparty?: string
  direction: 'income' | 'expense'
  /** 恒为非负，方向看 direction */
  amount: number
  kind: ParsedAccountKind
  mapId?: number
  occurredAt?: string
}

export interface ParsedArchive {
  fileName: string
  /** 最外层容器类型 */
  container: GkpContainer
  /** 场次时间：文件名优先，回落 GKP_Time */
  startedAt?: string
  /** 地图名：文件名优先，回落 GKP_Map */
  dungeonName: string
  /** 文件内 GKP_Map 原值，始终保留 */
  gkpMap?: string
  /** 文件内 GKP_Time 原值 */
  gkpTime?: number
  loot: ParsedLoot[]
  accounts: ParsedAccount[]
  /** 记录与收支里出现过的角色名，排除 System，去重；这是人数下限 */
  participants: string[]
  /** 解码后的 Lua 文本（binary 容器直接给出结构时为空） */
  text: string
  /** 原始字节的 sha1：入库用的内容指纹，改名/移动都能识别成同一份 */
  bufferHash: string
  /** 解码文本的 sha1，只做诊断（binary 容器下会是 sha1('')） */
  textHash: string
  /** 过滤前条数，给日志看「丢了多少」 */
  rawRecordCount: number
  rawAccountCount: number
  warnings: ParseWarning[]
}

export type ParseFailureReason =
  | 'empty'
  | 'read'
  | 'container'
  | 'decode'
  | 'not-gkp'
  | 'syntax'
  /** 加密容器：不是我们读不懂，而是它本来就不打算被外部读 */
  | 'encrypted'

export type ParseResult =
  | { ok: true; archive: ParsedArchive }
  | { ok: false; reason: ParseFailureReason; message: string; container?: GkpContainer }

export interface ParseOptions {
  /** 本场账本主角（角色目录名），用于 raid_accounts.character_name */
  character?: string
  /** 是否保留 szPlayer === 'System' 的收支，默认关（与茗伊插件默认一致） */
  includeSystem?: boolean
  /** 容器最多套几层，防畸形文件递归 */
  maxContainerDepth?: number
}

/** 归档文件名：`YYYY-MM-DD-HH-mm-ss[_序号]_<地图>.gkp.jx3dat`，老版本还缺时分秒 */
const ARCHIVE_NAME_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:-(\d{2})-(\d{2})-(\d{2}))?(?:-(\d+))?(?:_(.+?))?\.gkp\.jx3dat$/i

const GBK_REPLACEMENT = '\uFFFD'

/**
 * 茗伊新版的「数据保存模式 = 加密压缩」产物。
 *
 * 真机样本（2026-12-09 两场副本、共 4 份）实测：整份文件熵 7.99 bit/byte，
 * 256 种字节值全出现，头部每份都不同；KData 签名（offset 2 为 0x4b44）、
 * Binary 签名（`LuaData `）、zlib/gzip/brotli/zstd/lzf 全部对不上。
 * 也就是说它不是「读不懂」，而是加密过的——再怎么改解码逻辑都读不出来。
 *
 * 所以这里不做任何暴力尝试，只负责把它认出来，并把「用户该做什么」讲清楚。
 */
const ENCRYPTED_MESSAGE =
  '这是茗伊的加密格式，不是文本也不是 KData，程序读不了。' +
  '请在游戏里打开 茗伊插件集 → 数据设置，把「数据保存模式」改成明文（单行原始格式或多行缩进格式），' +
  '之后新产生的记录就能读；已经加密写入的旧文件无法回溯解密。'

/** 判断一坨字节是否像加密数据：几乎不可打印 + 高熵 */
function looksEncrypted(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.byteLength, 65536))
  if (sample.byteLength < 16) return false

  let printable = 0
  for (const byte of sample) {
    if ((byte >= 0x20 && byte < 0x7f) || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      printable += 1
    }
  }
  // 明文 Lua 表里 {}[]=" 和关键字占大头，可打印比例远高于一半
  if (printable / sample.byteLength > 0.55) return false

  const freq = new Uint32Array(256)
  for (const byte of sample) freq[byte] += 1
  let entropy = 0
  for (const count of freq) {
    if (count === 0) continue
    const p = count / sample.byteLength
    entropy -= p * Math.log2(p)
  }
  // 压缩或加密都在 7.5 以上，明文 Lua 通常 4~5
  return entropy > 6.5
}

/** 时间的合理区间：2000-01-01 ~ 2100-01-01，超出多半是字段错位 */
const MIN_EPOCH_SECONDS = 946_684_800
const MAX_EPOCH_SECONDS = 4_102_444_800

export interface ArchiveNameInfo {
  startedAt?: string
  dungeonName?: string
  sequence?: number
  /** 文件名里只有日期，没有时分秒 */
  dateOnly: boolean
}

/**
 * 从归档文件名里读开始时间与副本名。
 * 解析不出就返回 undefined——**不猜时间**，让调用方回落到 GKP_Time。
 */
export function parseArchiveName(fileName: string): ArchiveNameInfo {
  const match = ARCHIVE_NAME_RE.exec(fileName)
  if (!match) return { dateOnly: false }

  const [, y, mo, d, h, mi, s, seq, dungeon] = match
  const year = Number(y)
  const month = Number(mo)
  const day = Number(d)
  const dateOnly = h === undefined
  const hour = dateOnly ? 0 : Number(h)
  const minute = dateOnly ? 0 : Number(mi)
  const second = dateOnly ? 0 : Number(s)

  const info: ArchiveNameInfo = { dateOnly }
  if (dungeon && dungeon.trim()) info.dungeonName = dungeon.trim()
  if (seq !== undefined) info.sequence = Number(seq)

  const iso = isoFromParts(year, month, day, hour, minute, second)
  if (iso) info.startedAt = iso
  return info
}

/**
 * 解析一份 .jx3dat 字节。任何异常都收敛成 ParseResult，绝不抛。
 */
export function parseGkpBuffer(
  buffer: Buffer,
  fileName: string,
  options: ParseOptions = {}
): ParseResult {
  if (buffer.byteLength === 0) {
    return { ok: false, reason: 'empty', message: '文件是空的（0 字节）' }
  }

  const warnings: ParseWarning[] = []
  let unpacked: Unpacked
  try {
    unpacked = unpack(buffer, options.maxContainerDepth ?? 2, warnings)
  } catch (error) {
    return {
      ok: false,
      reason: 'container',
      message: `解不开容器：${firstLine(error)}`
    }
  }

  let table: Record<string, unknown>
  if (unpacked.container === 'text' && looksEncrypted(buffer)) {
    return {
      ok: false,
      reason: 'encrypted',
      message: ENCRYPTED_MESSAGE,
      container: 'text'
    }
  }

  try {
    const value = unpacked.value !== undefined ? unpacked.value : parseLuaText(unpacked.text ?? '')
    const record = asRecord(value)
    if (!record) {
      return {
        ok: false,
        reason: 'not-gkp',
        message: '解析结果不是 table',
        container: unpacked.container
      }
    }
    table = record
  } catch (error) {
    return {
      ok: false,
      reason: 'syntax',
      message: `Lua 解析失败：${firstLine(error)}`,
      container: unpacked.container
    }
  }

  const gkpMap = pickString(table, ['GKP_Map'])
  const gkpTime = pickNumber(table, ['GKP_Time'], 'GKP_Time', warnings)
  const recordList = asArray(table.GKP_Record)
  const accountList = asArray(table.GKP_Account)

  // 判"是不是金团表"只看有没有 GKP_ 前缀的键：刚开局时四段可能都还是空表，
  // 空表也说明这份数据我们读得懂，不该判失败。
  const hasGkpKey = Object.keys(table).some((key) => key.startsWith('GKP_'))
  if (!hasGkpKey) {
    return {
      ok: false,
      reason: 'not-gkp',
      message: '不是一个金团表（没有 GKP_ 前缀的键）',
      container: unpacked.container
    }
  }

  const nameInfo = parseArchiveName(fileName)
  if (nameInfo.dateOnly) {
    warnings.push({ field: 'fileName', detail: '文件名只有日期，时间按 00:00:00 处理' })
  }

  const character = options.character?.trim() ?? ''
  const loot: ParsedLoot[] = []
  const accounts: ParsedAccount[] = []
  const participants = new Set<string>()

  recordList.forEach((entry, index) => {
    const item = normalizeLoot(entry, index, warnings)
    if (!item) return
    loot.push(item)
    if (item.buyer && item.buyer !== 'System') participants.add(item.buyer)
  })

  accountList.forEach((entry, index) => {
    const item = normalizeAccount(entry, index, character, options, warnings)
    if (!item) return
    accounts.push(item)
    if (item.counterparty && item.counterparty !== 'System') participants.add(item.counterparty)
  })

  const text = unpacked.text ?? ''
  const startedAt = nameInfo.startedAt ?? epochToIso(gkpTime, 'GKP_Time', warnings)
  if (!startedAt) {
    warnings.push({ field: 'startedAt', detail: '文件名与 GKP_Time 都拿不到开始时间' })
  }

  return {
    ok: true,
    archive: {
      fileName,
      container: unpacked.container,
      startedAt,
      dungeonName: nameInfo.dungeonName ?? gkpMap ?? '',
      gkpMap,
      gkpTime,
      loot,
      accounts,
      participants: [...participants],
      text,
      bufferHash: createHash('sha1').update(buffer).digest('hex'),
      textHash: createHash('sha1').update(text).digest('hex'),
      rawRecordCount: recordList.length,
      rawAccountCount: accountList.length,
      warnings
    }
  }
}

/** 从路径读一次再解析；读失败单独一个 reason，和内容错误区分开 */
export function parseGkpFile(filePath: string, options: ParseOptions = {}): ParseResult {
  let buffer: Buffer
  try {
    buffer = readFileSync(filePath)
  } catch (error) {
    return { ok: false, reason: 'read', message: `读不到文件：${firstLine(error)}` }
  }
  return parseGkpBuffer(buffer, basename(filePath), options)
}

// ---------------------------------------------------------------- 容器层

interface Unpacked {
  container: GkpContainer
  /** 文本容器解出的 Lua 源码 */
  text?: string
  /** binary 容器直接给出的结构 */
  value?: unknown
}

function unpack(input: Buffer, depth: number, warnings: ParseWarning[]): Unpacked {
  const view = toArrayBuffer(input)

  if (view.byteLength >= 4 && isKData(view)) {
    if (depth <= 0) throw new Error('容器嵌套层数超过上限')
    const { payload } = readKData(view)
    const inner = unpack(Buffer.from(payload), depth - 1, warnings)
    return { ...inner, container: 'kdata' }
  }

  if (view.byteLength >= 8 && isBinary(view)) {
    const { payload } = readBinary(view, { encoding: 'gbk' })
    const value = mapToJs(payload)
    // Binary 里也可能只存了一段 Lua 源码字符串
    if (typeof value === 'string') return { container: 'binary', text: value }
    return { container: 'binary', value }
  }

  const text = decodeGbk(input, warnings)
  return { container: 'text', text }
}

/**
 * 库内部用 `buffer.buffer` 取底层 ArrayBuffer，**忽略 byteOffset**。
 * Node 的 Buffer 常是共享内存池的一段，直接传进去会读到池子的开头。
 * 所以一律先复制成独立 ArrayBuffer 再交给它。
 */
function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const slice = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
  return slice as ArrayBuffer
}

function decodeGbk(buffer: Buffer, warnings: ParseWarning[]): string {
  const text = iconv.decode(buffer, 'gbk')
  if (text.includes(GBK_REPLACEMENT)) {
    warnings.push({
      field: 'text',
      detail: 'GBK 解码遇到无法识别的字节，已替换为 �，其余内容保留'
    })
  }
  return text.replace(/^\uFEFF/, '')
}

function parseLuaText(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('文本是空的')
  // luadata 不认 `return` 前缀（会把它当全局变量），必须先剥
  const body = trimmed.replace(/^\s*return\s*/i, '')
  return luadata.unserialize(body, { dictType: 'object' })
}

/**
 * 把 binary 的 Map 网络转成普通 JS 值：
 * - 键是连续整数 → 数组（1 基或 0 基都认）
 * - 其余 → 普通对象
 */
function mapToJs(value: unknown): unknown {
  if (value instanceof Map) {
    const keys = [...value.keys()]
    if (keys.length === 0) return {}
    const allNumber = keys.every((key) => typeof key === 'number')
    if (allNumber) {
      const numbers = keys as number[]
      const max = Math.max(...numbers)
      const min = Math.min(...numbers)
      const dense = numbers.length === max - min + 1
      if (dense && (min === 0 || min === 1)) {
        const result: unknown[] = []
        for (const [key, item] of value) {
          result[Number(key) - min] = mapToJs(item)
        }
        return result
      }
    }
    const result: Record<string, unknown> = {}
    for (const [key, item] of value) {
      result[String(key)] = mapToJs(item)
    }
    return result
  }
  if (Array.isArray(value)) return value.map(mapToJs)
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = mapToJs(item)
    }
    return result
  }
  return value
}

// ---------------------------------------------------------------- 归一化

function normalizeLoot(entry: unknown, index: number, warnings: ParseWarning[]): ParsedLoot | null {
  const record = asRecord(entry)
  if (!record) {
    warnings.push({ field: `GKP_Record[${index}]`, detail: '不是 table，已跳过' })
    return null
  }
  if (pickBoolean(record, ['bDelete'])) return null

  const money = pickNumber(record, ['nMoney', 'nPrice'], `GKP_Record[${index}].nMoney`, warnings)
  const priceRaw = money ?? 0
  const nUiId = pickNumber(record, ['nUiId'], `GKP_Record[${index}].nUiId`, warnings)
  const category: ParsedLoot['category'] =
    priceRaw > 0 ? 'loot' : priceRaw < 0 ? 'subsidy' : nUiId === 0 ? 'manual' : 'loot'

  return {
    recordKey: pickString(record, ['key', 'recordKey']),
    itemName: pickString(record, ['szName', 'name']),
    quality: pickNumber(record, ['nQuality'], `GKP_Record[${index}].nQuality`, warnings),
    sourceNpc: pickString(record, ['szNpcName', 'szSourceName']),
    buyer: pickString(record, ['szPlayer', 'szBuyerName']),
    price: Math.abs(priceRaw),
    category,
    nUiId,
    occurredAt: epochToIso(
      pickNumber(record, ['nTime'], `GKP_Record[${index}].nTime`, warnings),
      `GKP_Record[${index}].nTime`,
      warnings
    )
  }
}

function normalizeAccount(
  entry: unknown,
  index: number,
  character: string,
  options: ParseOptions,
  warnings: ParseWarning[]
): ParsedAccount | null {
  const record = asRecord(entry)
  if (!record) {
    warnings.push({ field: `GKP_Account[${index}]`, detail: '不是 table，已跳过' })
    return null
  }
  if (pickBoolean(record, ['bDelete'])) return null

  const gold = pickNumber(record, ['nGold', 'nPrice'], `GKP_Account[${index}].nGold`, warnings)
  // 没金额的收支记录没有下发意义
  if (gold === undefined) return null
  // 不足 1 金忽略（照抄 MoneyUpdate 的第一条闸门）
  if (Math.abs(gold) < 1) return null

  const player = pickString(record, ['szPlayer', 'characterName']) ?? ''
  const isSystem = player === 'System'
  const includeSystem = options.includeSystem ?? false
  if (isSystem && !includeSystem) return null
  // 系统收支里零星卖店（<10 金）一律不当账
  if (isSystem && gold < 10) return null

  return {
    recordKey: pickString(record, ['key', 'recordKey']),
    characterName: character,
    counterparty: isSystem ? 'System' : player,
    direction: gold >= 0 ? 'income' : 'expense',
    amount: Math.abs(gold),
    kind: isSystem ? 'system' : 'trade',
    mapId: pickNumber(record, ['dwMapID'], `GKP_Account[${index}].dwMapID`, warnings),
    occurredAt: epochToIso(
      pickNumber(record, ['nTime'], `GKP_Account[${index}].nTime`, warnings),
      `GKP_Account[${index}].nTime`,
      warnings
    )
  }
}

// ---------------------------------------------------------------- 取值助手（别名层集中在这里）

function pickField(record: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    const value = record[name]
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

function pickString(record: Record<string, unknown>, names: string[]): string | undefined {
  const value = pickField(record, names)
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed === '' ? undefined : trimmed
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

/**
 * 数字字段：空值（'' / null / undefined）视为「字段缺失」，静默降级；
 * 只有「有值但转不成数」才记 warning——否则手动记录的每个空 szNpcName 都会刷一条日志。
 */
function pickNumber(
  record: Record<string, unknown>,
  names: string[],
  field: string,
  warnings: ParseWarning[]
): number | undefined {
  const value = pickField(record, names)
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value
    warnings.push({ field, detail: '数字不是有限值，已降级为 undefined', raw: String(value) })
    return undefined
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return undefined
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed)) return parsed
    warnings.push({ field, detail: `不是有效数字，已降级为 undefined`, raw: trimmed })
    return undefined
  }
  warnings.push({ field, detail: '类型无法转成数字，已降级为 undefined', raw: String(value) })
  return undefined
}

function pickBoolean(record: Record<string, unknown>, names: string[]): boolean {
  const value = pickField(record, names)
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const lowered = value.trim().toLowerCase()
    return lowered === 'true' || lowered === '1'
  }
  return false
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Map) return null
  return value as Record<string, unknown>
}

/** Lua 表可能是数组、也可能是「1 起的数字键对象」，统一成数组 */
function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return []
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0) return []
  const numbers = keys.map((key) => Number(key))
  if (numbers.some((num) => !Number.isInteger(num) || num < 0)) return []
  const min = Math.min(...numbers)
  const max = Math.max(...numbers)
  if (max - min + 1 !== numbers.length) return []
  return numbers
    .sort((a, b) => a - b)
    .map((num) => record[String(num)])
}

// ---------------------------------------------------------------- 时间

function isoFromParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): string | undefined {
  if (month < 1 || month > 12) return undefined
  if (day < 1 || day > 31) return undefined
  if (hour > 23 || minute > 59 || second > 59) return undefined
  const date = new Date(year, month - 1, day, hour, minute, second, 0)
  // 2 月 30 日这类会被 Date 自动进位，这里反查一次挡掉
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour
  ) {
    return undefined
  }
  return localIso(date)
}

function epochToIso(
  seconds: number | undefined,
  field: string,
  warnings: ParseWarning[]
): string | undefined {
  if (seconds === undefined) return undefined
  if (seconds < MIN_EPOCH_SECONDS || seconds > MAX_EPOCH_SECONDS) {
    warnings.push({ field, detail: '时间戳超出合理区间，已降级为 undefined', raw: String(seconds) })
    return undefined
  }
  return localIso(new Date(seconds * 1000))
}

/** ISO 8601 带本地时区偏移，形如 2026-12-07T20:43:37+08:00 */
function localIso(date: Date): string {
  const pad = (value: number): string => String(Math.abs(value)).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const offsetHours = pad(Math.floor(Math.abs(offset) / 60))
  const offsetMinutes = pad(Math.abs(offset) % 60)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${offsetHours}:${offsetMinutes}`
  )
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split('\n')[0]
}
