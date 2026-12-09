import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { APP_ID } from '@shared/constants'
import { registerIpc } from '@main/ipc'
import { notifyLedgerChanged } from '@main/ipc/ledger'
import { createMainWindow, getMainWindow } from '@main/window'
import { closeDatabase, getDatabaseHandle, initDatabase } from '@main/database/runtime'
import { readConfig, summarize } from '@main/services/app-config'
import { collector } from '@main/services/collector'
import { locateMyData } from '@main/services/game-dir'
import { backfillArchives, setDatabaseProvider } from '@main/services/importer'
import { initLogger, logError } from '@main/services/logger'
import { ensureDataDirs } from '@main/services/storage-dirs'

// userData 目录必须显式钉死：dev 模式下 app.getName() 是 "Electron"，
// 打包后才是产品名，不钉就会出现「同一个用户两套账本库」。
// 必须在 requestSingleInstanceLock 之前设置，单实例锁也依赖这个目录。
app.setName('jx3-ledger')
app.setPath('userData', join(app.getPath('appData'), 'jx3-ledger'))

// 日志目录要第一时间就绪：后面任何一步炸了，都得有地方落盘
initLogger(app.getPath('userData'))

// logs / reports / tmp / sources 一次建全：目录不存在会让用户以为程序没在工作
const dataDirs = ensureDataDirs(app.getPath('userData'))
for (const item of dataDirs.failed) {
  logError('storage-dirs', new Error(`创建 ${item.name} 目录失败：${item.error}`))
}

process.on('uncaughtException', (error) => {
  logError('main-uncaught', error)
})
process.on('unhandledRejection', (reason) => {
  logError('main-unhandled-rejection', reason)
})

// 单实例：第二个实例启动时唤起已有窗口，而不是再开一个
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = getMainWindow()
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })
}

// Windows 通知与任务栏分组需要显式设置
app.setAppUserModelId(APP_ID)

app.whenReady().then(() => {
  registerIpc()
  createMainWindow()

  // 先起窗口再初始化数据库：库坏了也要让用户看见错误提示，而不是白屏。
  // 是否建库由"有没有配过游戏目录"决定——未配置时连库文件都不创建。
  const config = summarize(readConfig(app.getPath('userData')))
  const dbStatus = initDatabase(config.configured)
  // 导入器拿连接走 provider，不在模块里 import database/runtime（那会把 electron 拖进测试）
  setDatabaseProvider(() => getDatabaseHandle()?.db ?? null)

  // 已配置就在启动时把监听挂上：用户开游戏的那一刻就该在工作，而不是等他进设置页
  if (config.configured && config.gameDir) {
    const dataDir = config.gameDir.dataDir ?? locateMyData(config.gameDir.root)
    if (dataDir) {
      collector.start(dataDir, app.getPath('userData'))

      // 启动补偿：工具没开时打的副本，这次启动补回来。
      // 异步、限流，绝不挡首屏——补偿的价值是"最终补上"，不是"立刻补上"。
      if (dbStatus.state === 'ready') {
        void backfillArchives(dataDir)
          .then((stats) => {
            if (stats.imported > 0) notifyLedgerChanged()
          })
          .catch((error) => logError('backfill', error))
      }
    } else {
      console.warn('[collector] 配置里没有可用的 MY#DATA，本次不启动监听')
    }
  }

  app.on('activate', () => {
    // macOS：点击 Dock 图标且无窗口时重建
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('will-quit', () => {
  collector.stop()
  closeDatabase()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
