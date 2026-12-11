/**
 * 金额的"金砖 / 元宝"拆分（用户 2026-12-11 定）。
 *
 * 金团金额动辄上万，纯数字读不出量级。剑三玩家习惯用两块图标说话：
 * 一金砖 = 10000 金，零头用元宝表示 —— 128000 就写成 12 金砖 8000 元宝。
 * 图标取自剑三图标库（212 号金砖、95 号元宝），已随包放在 assets/currency。
 */

export const GOLD_PER_BRICK = 10000

export type GoldUnit = 'brick' | 'yuanbao'

export interface GoldPart {
  unit: GoldUnit
  amount: number
}

export interface GoldSplit {
  /** 前缀符号：'' / '-' / '+' */
  sign: '' | '-' | '+'
  parts: GoldPart[]
}

/**
 * 拆成 [金砖, 元宝] 两段：不足一砖只给元宝，正好整砖不给元宝段。
 * `showPlus` 用于净额这类需要显式表达"多出来的"地方。
 */
export function splitGold(value: number, showPlus = false): GoldSplit {
  const rounded = Math.round(Number.isFinite(value) ? value : 0)
  const abs = Math.abs(rounded)
  const sign: GoldSplit['sign'] = rounded < 0 ? '-' : rounded > 0 && showPlus ? '+' : ''

  const bricks = Math.floor(abs / GOLD_PER_BRICK)
  const rest = abs - bricks * GOLD_PER_BRICK

  const parts: GoldPart[] = []
  if (bricks > 0) parts.push({ unit: 'brick', amount: bricks })
  if (rest > 0 || bricks === 0) parts.push({ unit: 'yuanbao', amount: rest })
  return { sign, parts }
}

/** 纯文本形态（tooltip、测试用）：128000 → `12金砖8000元宝` */
export function goldText(value: number, showPlus = false): string {
  const { sign, parts } = splitGold(value, showPlus)
  const body = parts
    .map((part) => `${part.amount}${part.unit === 'brick' ? '金砖' : '元宝'}`)
    .join('')
  return `${sign}${body}`
}
