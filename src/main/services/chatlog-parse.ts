/**
 * 聊天记录解析（E02-S7 的数据源）。
 *
 * 结论来自真机实测：茗伊的 `chat_log/chatlog_*.v2.db` 是**明文 SQLite**。
 *
 * 2026-12-14 20:03 起茗伊开始脱敏：他人 `talker` 变成 `……`，团队/房间里他人发言的
 * 拍团内容被星号替代，`金团记录` 功能本身也移除了。所以现在只认**系统频道的第一人称消息**：
 *
 * 1. 场次开始（MSG_SYS）`目前队伍分配模式为：拍团分配。`
 * 2. 结算信号（MSG_SYS）`离线和携带金钱即将达到上限的队友，将通过邮件发放工资。`
 *    或 `分配者正发起收入分配…`
 * 3. 本角色到账（MSG_MONEY）`你获得：1688800。`，单位「分」，÷100 才是金
 * 4. 本角色实付（MSG_SYS）`你花费[1金砖]购买了[元元衣·霸刀]`
 * 5. 副本名（MSG_ITEM）`你获得：[秘境宝藏·英雄洛阳之战]。` / `分配者将：[神兵玉匣·…·急]分配给…`
 *
 * 旧库兼容：12-14 20:03 之前的数据里还有团长广播的
 * `拍团目前总收入为：…每人底薪：…`，`parseSettlement` 仍然认，收入取底薪。
 *
 * 三个坑：
 * - 金额写法有三种：`3000金`、`1金砖`、`1金砖2000金`（1 金砖 = 10000 金）。
 * - `你获得：` 并不都是工资：拾取是 `你获得：[物品] × 4`，纯数字才可能是到账。
 * - 全服公告 `恭喜…以20万7264金高价夺得竞拍战利品[…]` **不是本场数据**，绝不解析。
 */

/**
 * 一块金砖折多少金。
 *
 * 2026-12-15 用真机数据校准：12-09 那场拍团总收入 150700 金，把当场所有 `花费[…]购买了[…]`
 * 按 10000 求和正好逐分相等（按 1000 只有 69700）；11-30 与 12-02 的差额也恰好是当场的追加金。
 * 旧值 1000 是错的，会把大额成交压低十倍。
 */
export const GOLD_PER_BRICK = 10000

/** `1金 = 100 分`：MSG_MONEY 的整数单位 */
export const CENTS_PER_GOLD = 100

/** 场次结算广播（金团助手 / 团长宏）解析结果 */
export interface Settlement {
  /** 拍团总收入（金） */
  totalGold: number
  /** 补贴总额（金） */
  subsidyGold: number
  /** 实际可分配金额（金） */
  payableGold: number
  /** 分配人数 */
  headCount: number
  /** 每人底薪（金） */
  baseGold: number
}

/** 成交记录 */
export interface Trade {
  buyer: string
  item: string
  /** 成交价（金），已把 `金砖` 折算进去 */
  gold: number
  /** 原始价格写法，排障用 */
  rawCost: string
}

/** 上架记录 */
export interface AuctionStart {
  speaker: string
  item: string
}

/** 补贴记录 */
export interface Subsidy {
  character: string
  gold: number
  rawCost: string
}

/** 纯数字（允许千分位逗号） */
export function parseAmount(raw: string): number | null {
  const text = raw.replace(/[,\s]/g, '')
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

/**
 * 价格文案 → 金。支持 `5000金`、`0金`、`3金砖`、`1金砖2000金`。
 * 认不出来返回 null（宁可空着，也不猜一个数写进账里）。
 */
export function parseGoldCost(raw: string): number | null {
  const text = raw.trim()
  const matched = /^(?:(\d+)\s*金砖)?\s*(?:(\d+)\s*金)?$/.exec(text)
  if (!matched) return null
  const bricks = matched[1] ? Number(matched[1]) : 0
  const gold = matched[2] ? Number(matched[2]) : 0
  if (!matched[1] && !matched[2]) return null
  return bricks * GOLD_PER_BRICK + gold
}

/**
 * 场次结算广播。真机上跨 476 场全部命中，且空格写法不一（有 `， 分配人数` 也有 `,分配人数`），
 * 所以分隔符与空白一律放宽，只要求字段按顺序出现。
 */
export function parseSettlement(text: string): Settlement | null {
  const pattern =
    /拍团目前总收入为[：:]\s*([\d,]+)\s*金[\s\S]*?补贴总费用[：:]\s*([\d,]+)\s*金[\s\S]*?实际可用分配金额[：:]\s*([\d,]+)\s*金[\s\S]*?分配人数[：:]\s*(\d+)[\s\S]*?每人底薪[：:]\s*([\d,]+)\s*金/
  const matched = pattern.exec(text)
  if (!matched) return null
  const totalGold = parseAmount(matched[1])
  const subsidyGold = parseAmount(matched[2])
  const payableGold = parseAmount(matched[3])
  const headCount = parseAmount(matched[4])
  const baseGold = parseAmount(matched[5])
  if (
    totalGold === null ||
    subsidyGold === null ||
    payableGold === null ||
    headCount === null ||
    baseGold === null
  ) {
    return null
  }
  return { totalGold, subsidyGold, payableGold, headCount, baseGold }
}

/**
 * `你获得：N。` 里的 N（单位：分）。
 * 只认纯数字：拾取消息是 `你获得：[物品] × 4。`，正则天然排除。
 * 兼容游戏聊天栏偶尔渲染出的 `你获得：970 金 0 银 0 铜。` 写法：
 * 1 金 = 100 分，1 银 = 1 分，1 铜 = 0.01 分（到账文案通常铜为 0）。
 */
export function parseMoneyGain(text: string): number | null {
  const trimmed = text.trim()
  const plain = /^你获得[：:]\s*([\d,]+)\s*。?$/.exec(trimmed)
  if (plain) return parseAmount(plain[1])

  const units = /^你获得[：:]\s*(\d+)\s*金\s*(\d+)\s*银\s*(\d+)\s*铜\s*。?$/.exec(trimmed)
  if (!units) return null
  const gold = parseAmount(units[1])
  const silver = parseAmount(units[2])
  const copper = parseAmount(units[3])
  if (gold === null || silver === null || copper === null) return null
  const cents = Math.round(gold * CENTS_PER_GOLD + silver + copper / 100)
  return Number.isSafeInteger(cents) ? cents : null
}

/** 这句话是不是这一场的工资到账（值恰好等于 底薪 × 100 分） */
export function isWageGain(settlement: Settlement, cents: number): boolean {
  return cents === settlement.baseGold * CENTS_PER_GOLD
}

/** `[房间][买家]：[买家]花费[2000金]购买了[朴磐囊]` */
export function parseTrade(text: string): Trade | null {
  const matched = /花费\[([^\]]+)\]购买了\[([^\]]+)\]/.exec(text)
  if (!matched) return null
  const gold = parseGoldCost(matched[1])
  if (gold === null) return null
  const buyer = parseRoomSpeaker(text)
  if (!buyer) return null
  return { buyer, item: matched[2].trim(), gold, rawCost: matched[1] }
}

/** `[房间][喊话人]：[夕迟指环]开始拍卖` */
export function parseAuctionStart(text: string): AuctionStart | null {
  const matched = /\[([^\]]+)\]开始拍卖/.exec(text)
  if (!matched) return null
  const speaker = parseRoomSpeaker(text)
  if (!speaker) return null
  return { speaker, item: matched[1].trim() }
}

/** `本次分配确认：[熏儿]的补贴为[500金]。` */
export function parseSubsidy(text: string): Subsidy | null {
  const matched = /本次分配确认[：:]\s*\[([^\]]+)\]的补贴为\[([^\]]+)\]/.exec(text)
  if (!matched) return null
  const gold = parseGoldCost(matched[2])
  if (gold === null) return null
  return { character: matched[1].trim(), gold, rawCost: matched[2] }
}

/**
 * 从「追加金」广播里取副本名：
 * `[房间][某人]：[某人]于 25人英雄洛阳之战 向团队里追加了[3000金]，请前往 25人英雄洛阳之战 …`
 * 结算行本身不带副本名，这是聊天里最可靠的一处来源。
 */
export function parseRaidName(text: string): string | null {
  const matched = /于\s*(.+?)\s*向团队里追加了/.exec(text)
  if (!matched) return null
  const name = matched[1].trim()
  return name.length > 0 ? name : null
}

/**
 * 从 `[房间][喊话人]：…` 里取喊话人。
 * 未带频道前缀的文本返回 null —— 这是刻意的，成交/上架只认房间频道，
 * 免得把团队里随口一句「XX 花费…」也记成账。
 */
export function parseRoomSpeaker(text: string): string | null {
  const matched = /^\s*\[房间\]\[([^\]]+)\][：:]/.exec(text)
  if (!matched) return null
  return normalizeName(matched[1])
}

/**
 * 角色名归一：`悲伤星期四@唯我独尊·梦江南` 里 `@唯我独尊` 是「区服内的服」，
 * `·梦江南` 是区服。对账只关心「谁」，所以去掉这两段。
 */
export function normalizeName(raw: string): string {
  const withoutServer = raw.split('·')[0] ?? raw
  const at = withoutServer.indexOf('@')
  return (at >= 0 ? withoutServer.slice(0, at) : withoutServer).trim()
}

/** 副本引用：`25人英雄洛阳之战` 这种带人数/难度前缀的原始串，拆成可入库的字段 */
export interface DungeonRef {
  /** 库里存的展示名，带前缀时保留前缀：`25人英雄洛阳之战` */
  name: string
  /** 去掉人数/难度后的本名：`洛阳之战` */
  base: string
  playerCount: number | null
  difficulty: string | null
  /** 可信度：受伤喊话≈追加金 > 秘境宝箱 */
  rank: number
}

const DUNGEON_PREFIX = /^(\d{1,2})人(英雄|普通|挑战|试炼)?\s*(.+)$/
const DIFFICULTY_ONLY = /^(英雄|普通|挑战|试炼)(.+)$/
/** `[秘境宝藏·…]` 里不是副本的条目 */
const NOT_A_DUNGEON = ['武林通鉴', '通关宝箱', '装备', '材料']

/** 把副本名拆成「人数 / 难度 / 本名」；`秘境宝藏·武林通鉴` 这类非副本要先排掉 */
export function describeDungeon(raw: string): DungeonRef {
  const name = raw.trim()
  const withCount = DUNGEON_PREFIX.exec(name)
  if (withCount) {
    return {
      name,
      base: withCount[3].trim(),
      playerCount: Number(withCount[1]),
      difficulty: withCount[2] ?? null,
      rank: 3
    }
  }
  const withDifficulty = DIFFICULTY_ONLY.exec(name)
  if (withDifficulty) {
    return {
      name,
      base: withDifficulty[2].trim(),
      playerCount: null,
      difficulty: withDifficulty[1],
      rank: 2
    }
  }
  return { name, base: name, playerCount: null, difficulty: null, rank: 1 }
}

/**
 * 团队受伤喊话：`[团队][某人·梦江南]：我在 25人英雄洛阳之战 被【阿史那承庆】击伤了`
 * 这是聊天里最密集的副本名来源（每场必有几次），且自带你进的人数与难度。
 * 只认「N人…」前缀，`我在 苍山洱海 被…`（野外/同盟）会被排掉。
 */
export function parseDungeonFromWound(text: string): DungeonRef | null {
  const matched = /^\[团队\]\[[^\]]+\][：:]\s*我在\s*(.+?)\s*被【/.exec(text)
  if (!matched) return null
  const raw = matched[1].trim()
  if (!/^\d{1,2}人/.test(raw)) return null
  return describeDungeon(raw)
}

/**
 * 秘境宝箱：`你获得：[秘境宝藏·普通洛阳之战]。` / `[秘境宝藏·洛阳之战]`
 * 还有第二种写法 `X获得：[秘境宝藏碎片·英雄洛阳之战]。`（全团每人都有一条碎片），
 * 碎片后面那段同样是副本名，一起认。
 * `武林通鉴`、`通关宝箱` 这类不是副本，直接排掉。
 */
export function parseDungeonFromTreasure(text: string): DungeonRef | null {
  const matched = /\[秘境宝藏(?:碎片)?·([^\]]+)\]/.exec(text)
  if (!matched) return null
  const inner = matched[1].trim()
  if (!inner || NOT_A_DUNGEON.some((word) => inner.includes(word))) return null
  const described = describeDungeon(inner)
  return { ...described, rank: 1 }
}

/**
 * 队内分配：`分配者将：[神兵玉匣·英雄洛阳之战·急]分配给只渔·乾坤一掷。`
 * 只有 `神兵玉匣·<副本>·<品质>` 这一种结构带副本名，别的物品（五行石、戒指）不认。
 */
export function parseDungeonFromAllocation(text: string): DungeonRef | null {
  const matched = /分配者将[：:]\s*\[([^\]]+)\]分配给/.exec(text)
  if (!matched) return null
  const parts = matched[1].split('·').map((part) => part.trim())
  if (parts[0] !== '神兵玉匣' || parts.length < 2) return null
  const inner = parts[1]
  if (!inner || NOT_A_DUNGEON.some((word) => inner.includes(word))) return null
  return { ...describeDungeon(inner), rank: 1 }
}

/** 场次开始：`目前队伍分配模式为：拍团分配。` */
export function isRaidStart(text: string): boolean {
  return /目前队伍分配模式为[：:]\s*拍团分配/.test(text)
}

/**
 * 拍团箱子 `[神兵玉匣·英雄洛阳之战·急]` 里带副本名。
 * 只认三段式：`神兵玉匣·元元腰带`（两段）是装备名，会把「元元腰带」当成副本，所以必须卡住。
 * 脱敏后房间频道的内容会被星号替代，这条只对旧库有效。
 */
export function parseDungeonFromVault(text: string): DungeonRef | null {
  const matched = /\[神兵玉匣·([^·\]]+)·[^·\]]+\]/.exec(text)
  if (!matched) return null
  const inner = matched[1].trim()
  if (!inner || NOT_A_DUNGEON.some((word) => inner.includes(word))) return null
  return { ...describeDungeon(inner), rank: 1 }
}

/**
 * 结算信号（系统频道，脱敏不影响）：
 * - `离线和携带金钱即将达到上限的队友，将通过邮件发放工资。`
 * - `分配者正发起收入分配，不在相同场景者无法投票，倒计时结束后默认反对。`
 */
export function isSettleSignal(text: string): boolean {
  return /将通过邮件发放工资/.test(text) || /发起收入分配/.test(text)
}

/** 本角色实付：`你花费[3000金]购买了[凌峦囊]（若侠士背包已满…` */
export interface SelfPurchase {
  item: string
  /** 实付金额（金），金砖已折算 */
  gold: number
  /** 原始价格写法，排障用 */
  rawCost: string
}

export function parseSelfPurchase(text: string): SelfPurchase | null {
  const matched = /你花费\[([^\]]+)\]购买了\[([^\]]+)\]/.exec(text)
  if (!matched) return null
  const gold = parseGoldCost(matched[1])
  if (gold === null) return null
  return { item: matched[2].trim(), gold, rawCost: matched[1] }
}
