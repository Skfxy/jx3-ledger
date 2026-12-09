import { join } from 'node:path'
import type { CollectorState } from '@shared/types'
import { GkpWatcher } from '@main/services/gkp-watcher'
import type { Skip, Snapshot } from '@main/services/gkp-watcher'
import { importSnapshot } from '@main/services/importer'
import { logError } from '@main/services/logger'

/**
 * 采集层运行时（E01-S5 / E01-S6 / E01-S7）。
 *
 * 只管"什么时候开始监听、什么时候停"：配置变了、目录失效了、清配置了都走这里，
 * 保证全局最多一个 watcher，不出现两套监听抢同一批文件。
 *
 * 归档快照在这里交给导入器：解析、幂等判断、事务写库都在 E01-S7 的层里，
 * 这里只统计结果并记日志。
 */
class CollectorRuntime {
  private watcher: GkpWatcher | null = null
  /** 是否处于"完全没配置"的状态；和"配了但没监听"要分开 */
  private unconfigured = true
  /** 新场次入库后的回调：界面刷新与托盘摘要都挂在这里 */
  private importedListeners: Array<() => void> = []

  /** 导入结果的累计计数，给报告与排查用 */
  readonly importStats = { imported: 0, duplicated: 0, failed: 0 }

  /** 订阅"有新场次进账"。返回取消订阅函数 */
  onImported(listener: () => void): () => void {
    this.importedListeners.push(listener)
    return () => {
      this.importedListeners = this.importedListeners.filter((item) => item !== listener)
    }
  }

  private emitImported(): void {
    for (const listener of this.importedListeners) {
      try {
        listener()
      } catch (error) {
        // 刷新失败不能影响落库——账已经记上了，界面晚一秒刷新无所谓
        console.error('[collector] 导入后回调失败:', error)
      }
    }
  }

  start(dataDir: string, baseDir: string): void {
    this.stop()
    this.unconfigured = false

    this.watcher = new GkpWatcher({
      tmpDir: join(baseDir, 'tmp'),
      sourcesDir: join(baseDir, 'sources'),
      onSnapshot: (snapshot: Snapshot) => {
        console.info(
          `[collector] 快照 ${snapshot.character}/${snapshot.fileName} ${snapshot.size}B ` +
            `hash=${snapshot.contentHash.slice(0, 8)} → ${snapshot.snapshotPath}`
        )
        if (snapshot.isArchive) this.importArchive(snapshot)
      },
      onSkip: (skip: Skip) => {
        console.warn(`[collector] 跳过 ${skip.sourcePath}（${skip.reason}，第 ${skip.attempts} 次）`)
      },
      onError: (message) => {
        console.error(`[collector] ${message}`)
        // 监听断了属于"用户会看到没反应"的那类问题，必须落盘
        logError('collector', new Error(message))
      }
    })

    this.watcher.start(dataDir)
    console.info(`[collector] 开始监听 ${dataDir}，watcher 数 ${this.watcher.watchedDirs}`)
  }

  /**
   * 归档 → 入库。`current.gkp` 不进这条链路：它随时会被改写，
   * 半写状态解析出来的东西只会误导（INV-13）。
   */
  private importArchive(snapshot: Snapshot): void {
    const outcome = importSnapshot(snapshot)
    if (!outcome) return

    if (outcome.status === 'success') {
      this.importStats.imported += 1
      console.info(`[import] ${snapshot.fileName} → 场次 #${outcome.raidId}`)
      // 账变了就要让看的人知道：账本页重新拉，托盘数字重算
      this.emitImported()
      return
    }
    if (outcome.status === 'duplicate') {
      this.importStats.duplicated += 1
      console.info(
        `[import] ${snapshot.fileName} 重复（${outcome.reason}${outcome.raidId ? `，已有 #${outcome.raidId}` : ''}）`
      )
      return
    }

    this.importStats.failed += 1
    console.error(`[import] ${snapshot.fileName} 导入失败：${outcome.error}`)
    logError('import', new Error(outcome.error), { file: snapshot.sourcePath })
  }

  /** 停止监听；采集状态回到"待机"，配置还在的话界面显示"已配置未监听" */
  stop(): void {
    if (this.watcher) {
      this.watcher.stop()
      this.watcher = null
    }
  }

  /** 完全没配置时调用，UI 显示"未配置" */
  reset(): void {
    this.stop()
    this.unconfigured = true
  }

  /**
   * 状态现算，不缓存：watcher 因为目录被删而自行摘掉后，
   * 这里必须立刻变成"待机"，不能还报"监听中"。
   */
  get collectorState(): CollectorState {
    if (this.unconfigured) return 'unconfigured'
    return this.watcher?.watching ? 'watching' : 'idle'
  }

  get stats(): { events: number; batches: number; snapshots: number; skipped: number } {
    return this.watcher?.stats ?? { events: 0, batches: 0, snapshots: 0, skipped: 0 }
  }
}

export const collector = new CollectorRuntime()
