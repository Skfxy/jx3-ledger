import { join } from 'node:path'
import type { CollectorState } from '@shared/types'
import { GkpWatcher } from '@main/services/gkp-watcher'
import type { Skip, Snapshot } from '@main/services/gkp-watcher'
import { characterNameOf } from '@main/services/game-dir'
import { parseGkpFile } from '@main/services/gkp-parse'
import { logError } from '@main/services/logger'

/**
 * 采集层运行时（E01-S5 / E01-S6）。
 *
 * 只管"什么时候开始监听、什么时候停"：配置变了、目录失效了、清配置了都走这里，
 * 保证全局最多一个 watcher，不出现两套监听抢同一批文件。
 *
 * 归档快照在这里顺手解析一次，把"容器是什么、解出多少条、降级了哪些字段"打进日志；
 * 入库（幂等、事务、冲突裁决）是 E01-S7，不在这一层做。
 */
class CollectorRuntime {
  private watcher: GkpWatcher | null = null
  /** 是否处于"完全没配置"的状态；和"配了但没监听"要分开 */
  private unconfigured = true

  /** 解析结果的累计计数，给报告与排查用 */
  readonly parseStats = { parsed: 0, failed: 0, warnings: 0 }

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
        if (snapshot.isArchive) this.parseArchive(snapshot)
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
   * 解析快照副本（不是游戏目录里的原文件）。
   * current.gkp 不进这条链路：它随时会被改写，半写状态解析出来的东西只会误导。
   */
  private parseArchive(snapshot: Snapshot): void {
    const result = parseGkpFile(snapshot.snapshotPath, {
      character: characterNameOf(snapshot.character)
    })

    if (!result.ok) {
      this.parseStats.failed += 1
      console.error(`[parse] ${snapshot.fileName} 解析失败（${result.reason}）：${result.message}`)
      logError('parse', new Error(result.message), {
        fileName: snapshot.fileName,
        reason: result.reason,
        sourcePath: snapshot.sourcePath
      })
      return
    }

    const { archive } = result
    this.parseStats.parsed += 1
    this.parseStats.warnings += archive.warnings.length
    console.info(
      `[parse] ${archive.fileName} 容器=${archive.container} 场次=${archive.dungeonName || '未知'} ` +
        `开始=${archive.startedAt ?? '未知'} 掉落=${archive.loot.length}/${archive.rawRecordCount} ` +
        `收支=${archive.accounts.length}/${archive.rawAccountCount} 警告=${archive.warnings.length}`
    )
    if (archive.warnings.length > 0) {
      const summary = archive.warnings
        .slice(0, 3)
        .map((item) => `${item.field}: ${item.detail}`)
        .join('；')
      console.warn(`[parse] ${archive.fileName} 字段降级 ${summary}`)
    }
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
