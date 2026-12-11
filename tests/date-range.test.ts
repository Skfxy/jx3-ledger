import { describe, expect, it } from 'vitest'
import { isRangeReversed } from '@shared/date-range'

/**
 * 区间颠倒的判定：统计页和 IPC 都靠它挡下「开始晚于结束」。
 * 挡不住的后果不是报错，是悄悄给出一个空结果——用户会以为那段时间没打本。
 */

describe('isRangeReversed', () => {
  it('开始晚于结束判为颠倒', () => {
    expect(isRangeReversed('2026-12-31T00:00:00+08:00', '2026-12-01T00:00:00+08:00')).toBe(true)
  })

  it('同一天不算颠倒', () => {
    expect(isRangeReversed('2026-12-01T00:00:00+08:00', '2026-12-01T23:59:59+08:00')).toBe(false)
  })

  it('缺一端或解析不出来时不判颠倒，交给上层当没筛', () => {
    expect(isRangeReversed(undefined, '2026-12-01T00:00:00+08:00')).toBe(false)
    expect(isRangeReversed('2026-12-01T00:00:00+08:00', null)).toBe(false)
    expect(isRangeReversed('不是日期', '2026-12-01T00:00:00+08:00')).toBe(false)
  })
})
