/**
 * 统计图的纯计算部分。
 *
 * 为什么单独拆出来：折线的退化形态（只有一个月、全是 0、有负数）最容易画错，
 * 而这些算错了界面不会报错，只会安静地画一条错线。放在这里就能被单测钉住，
 * 组件里只负责把算好的坐标贴到 SVG 上。
 */

export interface TrendPoint {
  label: string
  value: number
}

export interface ChartPadding {
  top: number
  right: number
  bottom: number
  left: number
}

export const DEFAULT_PADDING: ChartPadding = { top: 18, right: 24, bottom: 30, left: 72 }

export interface TrendLayout {
  /** Y 轴上下界（已含余量） */
  min: number
  max: number
  /** 画布上「净额为 0」那条线的 y */
  zeroY: number
  points: Array<TrendPoint & { x: number; y: number }>
  /** 直接喂给 `<polyline points>` 的字符串 */
  linePoints: string
}

const MIN_INNER = 40

/**
 * Y 轴只往有数据的一侧留余量：全是正数时不会在 0 下面凭空空出一块，
 * 有负数时才往下扩。全是 0 时退化成 [-1, 1]，只为把 0 轴画在中间。
 */
function scaleOf(values: number[]): { min: number; max: number } {
  if (values.length === 0) return { min: -1, max: 1 }

  let min = Math.min(0, ...values)
  let max = Math.max(0, ...values)
  if (min === 0 && max === 0) return { min: -1, max: 1 }

  const pad = (max - min) * 0.12
  if (max > 0) max += pad
  if (min < 0) min -= pad
  return { min, max }
}

export function buildTrendLayout(
  points: TrendPoint[],
  width: number,
  height: number,
  padding: ChartPadding = DEFAULT_PADDING
): TrendLayout {
  const innerW = Math.max(MIN_INNER, width - padding.left - padding.right)
  const innerH = Math.max(MIN_INNER, height - padding.top - padding.bottom)
  const { min, max } = scaleOf(points.map((point) => point.value))

  const yOf = (value: number): number => padding.top + innerH * ((max - value) / (max - min || 1))
  const xOf = (index: number): number => {
    // 只有一个点时居中：贴着左轴会让「这个月就一场」看起来像被截断
    if (points.length <= 1) return padding.left + innerW / 2
    return padding.left + (innerW * index) / (points.length - 1)
  }

  const laidOut = points.map((point, index) => ({
    ...point,
    x: xOf(index),
    y: yOf(point.value)
  }))

  return {
    min,
    max,
    zeroY: yOf(0),
    points: laidOut,
    linePoints: laidOut.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')
  }
}

/** 一句话说清某条线在全球范围里是否「全在 0 以上 / 以下」，供图例与文案用 */
export function trendSign(points: TrendPoint[]): 'up' | 'down' | 'mixed' | 'flat' {
  if (points.length === 0) return 'flat'
  const hasPositive = points.some((point) => point.value > 0)
  const hasNegative = points.some((point) => point.value < 0)
  if (hasPositive && hasNegative) return 'mixed'
  if (hasNegative) return 'down'
  if (hasPositive) return 'up'
  return 'flat'
}

/** 副本排行榜的两种读法 */
export type RankMetric = 'net' | 'count'

export interface RankableRow {
  raidCount: number
  netTotal: number
}

/**
 * 排名与条长基准一起算，避免界面上「排序用一套、条长用另一套」而对不上。
 * 净额按绝对值排：一场补贴很重的副本亏得最狠，也该排在最上面被看见。
 */
export function rankRows<T extends RankableRow>(
  rows: T[],
  metric: RankMetric
): { rows: T[]; max: number } {
  const valueOf = (row: T): number => (metric === 'net' ? Math.abs(row.netTotal) : row.raidCount)
  const sorted = [...rows].sort((a, b) => {
    const diff = valueOf(b) - valueOf(a)
    return diff !== 0 ? diff : a.raidCount - b.raidCount
  })
  return { rows: sorted, max: sorted.reduce((max, row) => Math.max(max, valueOf(row)), 0) }
}
