/**
 * 聊天记录解析（E02-S7 的数据源）。
 *
 * 结论来自真机实测：茗伊的 `chat_log/chatlog_*.v2.db` 是**明文 SQLite**，
 * 里面五类消息足以支撑一场副本的账：
 *
 * 1. 结算锚点（MSG_ROOM）
 *    `拍团目前总收入为：705500金，补贴总费用：12500金， 实际可用分配金额：693000金， 分配人数：25， 每人底薪：27720金。`
 *    —— 这条一出现，就代表这一场已经结算完，账可以闭合。
 * 2. 本角色到账（MSG_MONEY）`你获得：2772000。`，单位是「分」，除以 100 才是金。
 * 3. 成交（MSG_ROOM）`[房间][买家]：[买家]花费[2000金]购买了[朴磐囊]`
 * 4. 上架（MSG_ROOM）`[房间][喊话人]：[夕迟指环]开始拍卖`
 * 5. 补贴（MSG_ROOM）`本次分配确认：[熏儿]的补贴为[500金]。`
 *
 * 三个坑，写成代码时一并兜住：
 * - 金额写法有两种：`5000金` 与 `1金砖2000金`（金砖按 1000 金计）。
 * - `你获得：` 并不都是工资：拾取也用它，只是后面跟物品名而不是纯数字。
 * - 全服公告 `恭喜…“某人”以20万7264金高价夺得竞拍战利品[…]` **不是本场数据**，
 *   它是全服广播，拿它算场次收入会算出十几倍的假数字，所以这里刻意不解析它。
 */

/** 一块金砖折多少金（游戏内交易单位，实测写法 `1金砖2000金` = 3000 金） */
export const GOLD_PER_BRICK = 1000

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
 */
export function parseMoneyGain(text: string): number | null {
  const matched = /^你获得[：:]\s*([\d,]+)\s*。?$/.exec(text.trim())
  if (!matched) return null
  return parseAmount(matched[1])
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
