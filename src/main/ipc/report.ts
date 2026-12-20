import { app, ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { EnvReportResult } from '@shared/types'
import { readConfig, summarize } from '@main/services/app-config'
import { isChatlogIngestRunning } from '@main/services/chatlog-runtime'
import { buildEnvReport, saveEnvReport } from '@main/services/env-report'
import { locateMyData } from '@main/services/game-dir'
import { logError } from '@main/services/logger'

/**
 * 环境检测报告 IPC（E01-S4）。
 *
 * 报告要拿到真机上跑，所以这里只做三件事：读配置、重新定位 MY#DATA、把结果写进应用数据目录。
 * 全程不碰游戏目录的写入权限——定位与扫描都是只读的。
 */
export function registerReportIpc(): void {
  ipcMain.handle(IPC.REPORT_GENERATE, async (): Promise<EnvReportResult> => {
    const started = Date.now()
    const config = readConfig(app.getPath('userData'))
    const dir = config.gameDir
    if (!dir) return { ok: false, error: '还没配置游戏目录，先配一个再来导出报告' }

    // 不信配置里缓存的 dataDir：用户可能挪过插件，重新定位一次成本很低
    let dataDir: string | null = null
    try {
      dataDir = locateMyData(dir.root)
      const now = new Date()
      const report = await buildEnvReport({
        root: dir.root,
        dataDir,
        appVersion: app.getVersion(),
        now,
        // 报告第【1】节带上应用数据目录与采集状态：
        // 用户第一次找不到 logs/tmp 就是吃了"只写文档没写进报告"的亏
        appDataDir: app.getPath('userData'),
        collectorState: isChatlogIngestRunning() ? 'watching' : summarize(config).collectorState
      })
      const path = saveEnvReport(app.getPath('userData'), report.text, now)
      return {
        ok: true,
        path,
        text: report.text,
        summary: report.summary,
        durationMs: Date.now() - started
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const logPath = logError('report', error, { root: dir.root, dataDir: dataDir ?? null })
      return {
        ok: false,
        error: `生成报告失败：${message}${logPath ? `\n错误日志：${logPath}` : ''}`
      }
    }
  })
}
