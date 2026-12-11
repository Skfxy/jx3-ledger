import { describe, expect, it } from 'vitest'
import { goldText, splitGold, GOLD_PER_BRICK } from '../src/renderer/utils/gold'

/**
 * 金额拆分（2026-12-11 用户定的展示口径）：
 * 一金砖 = 10000 金，零头用元宝；128000 读作「12 金砖 8000 元宝」。
 */
describe('splitGold', () => {
  it('一万以上拆成金砖 + 元宝', () => {
    expect(splitGold(128000)).toEqual({
      sign: '',
      parts: [
        { unit: 'brick', amount: 12 },
        { unit: 'yuanbao', amount: 8000 }
      ]
    })
  })

  it('正好整砖时不带元宝段', () => {
    expect(splitGold(20000)).toEqual({ sign: '', parts: [{ unit: 'brick', amount: 2 }] })
  })

  it('不足一砖只有元宝段', () => {
    expect(splitGold(7176)).toEqual({ sign: '', parts: [{ unit: 'yuanbao', amount: 7176 }] })
  })

  it('0 显示成一个 0 元宝，不显示金砖', () => {
    expect(splitGold(0)).toEqual({ sign: '', parts: [{ unit: 'yuanbao', amount: 0 }] })
  })

  it('负数带减号，金额取绝对值', () => {
    expect(splitGold(-128000)).toEqual({
      sign: '-',
      parts: [
        { unit: 'brick', amount: 12 },
        { unit: 'yuanbao', amount: 8000 }
      ]
    })
  })

  it('showPlus 只对正数生效，0 不加号', () => {
    expect(splitGold(10000, true).sign).toBe('+')
    expect(splitGold(0, true).sign).toBe('')
    expect(splitGold(-1, true).sign).toBe('-')
  })

  it('小数四舍五入到整金', () => {
    expect(splitGold(1234.6)).toEqual({ sign: '', parts: [{ unit: 'yuanbao', amount: 1235 }] })
  })

  it('一砖的门槛按常量算，改常量不影响断言的语义', () => {
    expect(GOLD_PER_BRICK).toBe(10000)
    expect(splitGold(GOLD_PER_BRICK - 1).parts).toEqual([{ unit: 'yuanbao', amount: 9999 }])
  })
})

describe('goldText', () => {
  it('纯文本形态与图标形态一一对应', () => {
    expect(goldText(128000)).toBe('12金砖8000元宝')
    expect(goldText(20000)).toBe('2金砖')
    expect(goldText(420)).toBe('420元宝')
    expect(goldText(-12000, true)).toBe('-1金砖2000元宝')
    expect(goldText(30000, true)).toBe('+3金砖')
  })
})
