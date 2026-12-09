import { describe, expect, it } from 'vitest'
import { countsInStats, parseDungeonScale } from '@shared/dungeon-scale'

/**
 * 规格判断只有一个不可退让的要求：**判不出时不能把这场算成「不该记」**。
 * 表不全、名字怪异都只该影响标签，不该影响用户看到的钱。
 */

describe('parseDungeonScale', () => {
  it('名字里的 N人 优先采信', () => {
    expect(parseDungeonScale('25人英雄洛阳之战')).toBe('25')
    expect(parseDungeonScale('10人普通白帝江关')).toBe('10')
    expect(parseDungeonScale('2026-12-07-20-43-37_25人英雄洛阳之战')).toBe('25')
  })

  it('名字里带空格、全角空格也能判', () => {
    expect(parseDungeonScale('25 人英雄 洛阳之战')).toBe('25')
    expect(parseDungeonScale('10　人普通')).toBe('10')
  })

  it('表里收录的 5 人本判成 other', () => {
    expect(parseDungeonScale('无量宫')).toBe('other')
    expect(parseDungeonScale('英雄无量宫')).toBe('other')
  })

  it('判不出就是 unknown，不猜', () => {
    expect(parseDungeonScale('雷域大泽')).toBe('unknown')
    expect(parseDungeonScale('')).toBe('unknown')
    expect(parseDungeonScale(null)).toBe('unknown')
    expect(parseDungeonScale(undefined)).toBe('unknown')
  })

  it('只有 other 不计入统计，unknown 按计入处理', () => {
    expect(countsInStats('25')).toBe(true)
    expect(countsInStats('10')).toBe(true)
    expect(countsInStats('unknown')).toBe(true)
    expect(countsInStats('other')).toBe(false)
  })
})
