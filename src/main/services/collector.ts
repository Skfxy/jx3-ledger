import { join } from 'node:path'
import type { CollectorState } from '@shared/types'
import { GkpWatcher } from '@main/services/gkp-watcher'
import type { Skip, Snapshot } from '@main/services/gkp-watcher'
import { logError } from '@main/services/logger'

/**
 * 采集层运行时（E01-S5）。
 *
 * 只管"什么时候开始监听、什么时候停"：配置变了、目录失效了、清配置了都走这里，
 * 保证全局最多一个 watcher，不出现两套监听抢同一批文件。
 * 解析与入库（E01-S6/S7）挂在 onSnapshot 上，这里先把快照与日志铺好。
 */
class CollectorRuntime {
  private watcher: GkpWatcher | null = null
  /** 是否处于"完全没配置"的状态；和"配了但没监听"要分开 */
  private unconfigured = true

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
