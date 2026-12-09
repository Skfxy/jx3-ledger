import { describe, expect, it } from 'vitest'
import { formatGold, formatSignedGold, formatTodayLabel } from '@main/services/ledger-format'

/**
 * 托盘金额文案。规则和账本页同一口径：上万折"万"，其余千分位。
 * 用 toLocaleString 现算期望值，避免绑死在某个 Node ICU 版本的千分位写法上。
 */
const zh = (value: number): string => value.toLocaleString('zh-CN')

describe('formatGold', () => {
  it('一万以下按千分位', () => {
    expect(formatGold(0)).toBe('0')
    expect(formatGold(1200)).toBe(zh(1200))
    expect(formatGold(9999)).toBe(zh(9999))
  })

  it('整万不留小数点', () => {
    expect(formatGold(10000)).toBe('1 万')
    expect(formatGold(20000)).toBe('2 万')
  })

  it('非整万保留一位小数', () => {
    expect(formatGold(12000)).toBe('1.2 万')
    expect(formatGold(15300)).toBe('1.5 万')
  })

  it('负数同样折万（净收益可能是负的）', () => {
    expect(formatGold(-15000)).toBe('-1.5 万')
  })
})

describe('formatSignedGold', () => {
  it('正数带 +，负数和零不带', () => {
    expect(formatSignedGold(1200)).toBe(`+${zh(1200)}`)
    expect(formatSignedGold(-300)).toBe(`-${zh(300)}`)
    expect(formatSignedGold(0)).toBe('0')
  })
})

describe('formatTodayLabel', () => {
  it('今天没有场次时说人话', () => {
    expect(formatTodayLabel({ raidCount: 0, netTotal: 0 })).toBe('今天还没有场次')
  })

  it('有场次时给场次与净收益', () => {
    expect(formatTodayLabel({ raidCount: 2, netTotal: 1500 })).toBe(
      `今日 2 场 · 净 +${zh(1500)}`
    )
  })

  it('亏损的今日也要显示出来', () => {
    expect(formatTodayLabel({ raidCount: 1, netTotal: -800 })).toBe(`今日 1 场 · 净 -${zh(800)}`)
  })
})
