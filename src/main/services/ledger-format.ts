import type { TodaySummary } from '@main/services/ledger-store'

/**
 * 金额与菜单文案的格式化（E01-S8）。
 *
 * 单独成文件是为了可测：托盘模块 import 了 electron，在 vitest 里跑不起来，
 * 但"1 万折成 1 万"这种规则恰恰是最容易写错、也最该被钉住的部分。
 */

/** 金团金额动辄上万，直接铺满数字反而不好读 */
export function formatGold(value: number): string {
  if (Math.abs(value) >= 10000) {
    const wan = value / 10000
    return `${wan.toFixed(wan % 1 === 0 ? 0 : 1)} 万`
  }
  return value.toLocaleString('zh-CN')
}

/** 收益正数带 +，负数自带 -，0 就是 0 */
export function formatSignedGold(value: number): string {
  return value > 0 ? `+${formatGold(value)}` : formatGold(value)
}

/** 托盘菜单首行：今天没场次时给一句人话，而不是"今日 0 场 · 净 0" */
export function formatTodayLabel(summary: TodaySummary): string {
  if (summary.raidCount === 0) return '今天还没有场次'
  return `今日 ${summary.raidCount} 场 · 净 ${formatSignedGold(summary.netTotal)}`
}
