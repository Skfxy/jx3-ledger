import { describe, expect, it } from 'vitest'
import { buildTrendLayout, rankRows, trendSign, type TrendPoint } from '../src/renderer/utils/stat-charts'

/**
 * 折线的退化形态必须在数据层就锁住：算错了界面不报错，只会安静地画歪。
 * 这里覆盖计划矩阵里的 SINGLE_MONTH / NEGATIVE_MONTH / RANK_TOGGLE 三行。
 */
const pad = { top: 18, right: 24, bottom: 30, left: 72 }
const WIDTH = 624
const HEIGHT = 200

describe('buildTrendLayout', () => {
  it('单月时这个点水平居中，不贴左轴', () => {
    const layout = buildTrendLayout([{ label: '2026-11', value: 27720 }], WIDTH, HEIGHT, pad)

    expect(layout.points).toHaveLength(1)
    const center = pad.left + (WIDTH - pad.left - pad.right) / 2
    expect(layout.points[0].x).toBeCloseTo(center, 5)
    // 单点仍在绘图区内
    expect(layout.points[0].y).toBeGreaterThanOrEqual(pad.top)
    expect(layout.points[0].y).toBeLessThanOrEqual(HEIGHT - pad.bottom)
  })

  it('全 0 时 Y 轴退化成 [-1, 1]，0 轴落在画面正中', () => {
    const points: TrendPoint[] = [
      { label: '2026-10', value: 0 },
      { label: '2026-11', value: 0 }
    ]
    const layout = buildTrendLayout(points, WIDTH, HEIGHT, pad)
    const middle = pad.top + (HEIGHT - pad.top - pad.bottom) / 2

    expect(layout.min).toBe(-1)
    expect(layout.max).toBe(1)
    expect(layout.zeroY).toBeCloseTo(middle, 5)
    // 两个点都压在 0 轴上，线是水平的一条
    expect(layout.points[0].y).toBeCloseTo(layout.points[1].y, 5)
  })

  it('有负数时 0 轴在画面内，负点落在 0 轴下方', () => {
    const layout = buildTrendLayout(
      [
        { label: '2026-10', value: 120000 },
        { label: '2026-11', value: -30000 }
      ],
      WIDTH,
      HEIGHT,
      pad
    )

    expect(layout.min).toBeLessThan(0)
    expect(layout.max).toBeGreaterThan(0)
    expect(layout.zeroY).toBeGreaterThan(pad.top)
    expect(layout.zeroY).toBeLessThan(HEIGHT - pad.bottom)
    // SVG 里 y 越大越靠下
    expect(layout.points[1].y).toBeGreaterThan(layout.zeroY)
    expect(layout.points[0].y).toBeLessThan(layout.zeroY)
  })

  it('全正数时上方留白，0 轴贴底不被额外撑开', () => {
    const layout = buildTrendLayout(
      [
        { label: '2026-10', value: 10000 },
        { label: '2026-11', value: 50000 }
      ],
      WIDTH,
      HEIGHT,
      pad
    )

    expect(layout.min).toBe(0)
    expect(layout.zeroY).toBeCloseTo(HEIGHT - pad.bottom, 5)
  })

  it('点数按月份顺序铺满横向绘图区', () => {
    const layout = buildTrendLayout(
      [
        { label: '2026-09', value: 1 },
        { label: '2026-10', value: 2 },
        { label: '2026-11', value: 3 }
      ],
      WIDTH,
      HEIGHT,
      pad
    )

    expect(layout.points[0].x).toBeCloseTo(pad.left, 5)
    expect(layout.points[2].x).toBeCloseTo(WIDTH - pad.right, 5)
    expect(layout.linePoints.split(' ')).toHaveLength(3)
  })

  it('空数据不产生 NaN 坐标', () => {
    const layout = buildTrendLayout([], WIDTH, HEIGHT, pad)
    expect(layout.points).toHaveLength(0)
    expect(layout.linePoints).toBe('')
    expect(Number.isNaN(layout.zeroY)).toBe(false)
  })
})

describe('trendSign', () => {
  it('区分全正、全负、正负混合与全 0', () => {
    expect(trendSign([{ label: 'a', value: 1 }])).toBe('up')
    expect(trendSign([{ label: 'a', value: -1 }])).toBe('down')
    expect(
      trendSign([
        { label: 'a', value: -1 },
        { label: 'b', value: 2 }
      ])
    ).toBe('mixed')
    expect(trendSign([{ label: 'a', value: 0 }])).toBe('flat')
    expect(trendSign([])).toBe('flat')
  })
})

describe('rankRows', () => {
  const rows = [
    { dungeonName: '白帝江关', raidCount: 3, netTotal: -180000 },
    { dungeonName: '雷域大泽', raidCount: 8, netTotal: 120000 },
    { dungeonName: '冰封千山', raidCount: 1, netTotal: 27720 }
  ]

  it('按净额排时亏损最大的排最前，条长基准取绝对值', () => {
    const ranked = rankRows(rows, 'net')

    expect(ranked.rows.map((row) => row.dungeonName)).toEqual(['白帝江关', '雷域大泽', '冰封千山'])
    expect(ranked.max).toBe(180000)
  })

  it('按场次排时次数最多的排最前，条长基准是场次', () => {
    const ranked = rankRows(rows, 'count')

    expect(ranked.rows.map((row) => row.dungeonName)).toEqual(['雷域大泽', '白帝江关', '冰封千山'])
    expect(ranked.max).toBe(8)
  })

  it('空列表返回空排名与 0 基准，不除零', () => {
    const ranked = rankRows([], 'net')
    expect(ranked.rows).toEqual([])
    expect(ranked.max).toBe(0)
  })

  it('不改动传入数组的顺序', () => {
    const original = [...rows]
    rankRows(rows, 'count')
    expect(rows).toEqual(original)
  })
})
