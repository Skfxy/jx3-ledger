import { afterAll, describe, expect, it } from 'vitest'
import { queryRaids, queryStatistics } from '@main/services/ledger-query'
import { closeAll, makeDb, seedRaids } from './helpers/seed-raids'

/**
 * 5 万场次下的首屏耗时（E03-S3 / KR-3.2）。
 *
 * 计的是「统计页首屏真正会跑的那几条语句」：`queryStatistics` 五条聚合
 * + 账本列表第一页。加缓存之前先看这组数字——P95 在 300ms 以内就不加，
 * 免得为了几十毫秒引入一套失效逻辑。
 *
 * 阈值写在断言里是为了防回归，不是为了卡秒表：数字随机器波动，
 * 实测值会打印出来供 plan 记录。
 */

const RAID_COUNT = 50_000
const ROUNDS = 20

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, index)]
}

afterAll(closeAll)

describe('5 万场次性能', () => {
  it('统计 + 列表首屏 P95 ≤ 300ms', () => {
    const db = makeDb()
    seedRaids(db, RAID_COUNT, 8, 20261211)

    const range = {
      from: '2026-01-01T00:00:00+08:00',
      to: '2026-12-31T23:59:59+08:00'
    }

    // 冷启动：进程刚起来、缓存空着，这次包含全部五条聚合
    const coldStart = performance.now()
    queryStatistics(db, range)
    queryRaids(db, { ...range, pageSize: 50 })
    const cold = performance.now() - coldStart

    const samples: number[] = []
    for (let i = 0; i < ROUNDS; i += 1) {
      const start = performance.now()
      queryStatistics(db, range)
      queryRaids(db, { ...range, stats: 'included', pageSize: 50 })
      samples.push(performance.now() - start)
    }

    const p50 = percentile(samples, 50)
    const p95 = percentile(samples, 95)
    const max = Math.max(...samples)
    console.log(
      `[perf] ${RAID_COUNT} 场 · 首屏冷启动=${cold.toFixed(1)}ms；同区间重进 p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms max=${max.toFixed(1)}ms`
    )

    expect(p95).toBeLessThanOrEqual(300)
  }, 120_000)
})
