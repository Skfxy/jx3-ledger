import { app, BrowserWindow, dialog, globalShortcut } from 'electron'
import { APP_DISPLAY_NAME, APP_ID } from '@shared/constants'
import { registerIpc } from '@main/ipc'
import { initFloatBall } from '@main/ipc/window'
import { notifyLedgerChanged } from '@main/ipc/ledger'
import { emptyChatlogDiagnostics, setChatlogDiagnosticsProvider } from '@main/ipc/diagnostics'
import { startPresenceWatcher, stopPresenceWatcher } from '@main/ipc/presence'
import {
  createMainWindow,
  isTrayAvailable,
  markQuitting,
  showMainWindow
} from '@main/window'
import { closeDatabase, getDatabaseHandle, initDatabase } from '@main/database/runtime'
import { readConfig, summarize } from '@main/services/app-config'
import { startChatlogIngest } from '@main/services/chatlog-runtime'
import type { ChatlogIngestHandle } from '@main/services/chatlog-runtime'
import { handleAutoRecorded } from '@main/services/auto-record-notify'
import { startSchoolSync } from '@main/services/character-school-sync'
import type { SchoolSyncHandle } from '@main/services/character-school-sync'
import { flushFloatBall, toggleMainWindow } from '@main/services/float-ball'
import { locateMyData } from '@main/services/game-dir'
import { startGamePolling, stopGamePolling } from '@main/services/game-process'
import { initLogger, logError } from '@main/services/logger'
import { shouldStartHidden } from '@main/services/startup'
import { ensureDataDirs } from '@main/services/storage-dirs'
import {
  coreDataSize,
  formatBytes,
  migrateLegacyData,
  needsDataMigration,
  resolveDataLocation
} from '@main/services/data-location'
import { createTray, destroyTray, notifyGameStarted, refreshTraySummary } from '@main/services/tray'
import { destroyNotifyToast } from '@main/services/notify-toast'

// userData 目录必须显式钉死：dev 模式下 app.getName() 是 "Electron"，
// 打包后才是产品名，不钉就会出现「同一个用户两套账本库」。
// 必须在 requestSingleInstanceLock 之前设置，单实例锁也依赖这个目录。
//
// 打包版默认落到 <安装目录>\data（释放系统盘），安装目录不可写时回退 %APPDATA%\jx3-ledger；
// 旧数据的一次性迁移在 whenReady 里弹确认框后执行。
app.setName('jx3-ledger')
const dataPlan = resolveDataLocation({
  appDataDir: app.getPath('appData'),
  exePath: app.getPath('exe'),
  isPackaged: app.isPackaged
})
app.setPath('userData', dataPlan.root)

process.on('uncaughtException', (error) => {
  logError('main-uncaught', error)
})
process.on('unhandledRejection', (reason) => {
  logError('main-unhandled-rejection', reason)
})

// 开机自启拉起的实例带 --hidden：窗口照建但不显示，托盘点开是秒开
const startHidden = shouldStartHidden(process.argv)

// 聊天记录补账的句柄：库没就绪时它也会起，信号自己跳过，等库好了自然开始记
let chatlogIngest: ChatlogIngestHandle | null = null
// 角色心法自动识别（E02-S11）：监听 dungeon_stat.v3.db 的 mtime，登录/切心法就预填心法
let schoolSync: SchoolSyncHandle | null = null

// 单实例：第二个实例启动时唤起已有窗口，而不是再开一个。
// 注意这里必须真的 show——用户双击图标是他"要看见窗口"的唯一信号，
// 不能因为那边是 --hidden 启动的就一直不露脸。
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })
}

// Windows 通知与任务栏分组需要显式设置
app.setAppUserModelId(APP_ID)

app.whenReady().then(async () => {
  let finalRoot = dataPlan.root
  let locationWarning = dataPlan.fallbackReason ?? ''

  // 打包版首次运行：旧数据在 %APPDATA%\jx3-ledger 且安装目录 data 为空时，确认后安全迁移
  if (dataPlan.mode === 'install-dir' && dataPlan.targetDir && needsDataMigration(dataPlan)) {
    const legacyDir = dataPlan.legacyDir
    const targetDir = dataPlan.targetDir
    let accepted = false
    try {
      accepted =
        dialog.showMessageBoxSync({
          type: 'question',
          buttons: ['迁移到安装目录', '暂不迁移'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
          title: APP_DISPLAY_NAME,
          message: '检测到旧版账本数据，是否迁移到程序安装目录？',
          detail:
            `旧目录：${legacyDir}\n新目录：${targetDir}\n` +
            `核心数据约 ${formatBytes(coreDataSize(legacyDir))}。迁移成功后会清理旧目录以释放系统盘空间；` +
            '游戏目录配置与历史账本都会保留。'
        }) === 0
    } catch (error) {
      accepted = false
      locationWarning = `迁移确认框打开失败：${error instanceof Error ? error.message : String(error)}`
    }

    if (accepted) {
      const report = migrateLegacyData(legacyDir, targetDir)
      if (report.status === 'migrated') {
        finalRoot = targetDir
        if (report.skippedDirs && report.skippedDirs.length > 0) {
          logError('data-location', new Error(report.message))
        }
      } else {
        finalRoot = legacyDir
        locationWarning = `迁移到安装目录失败（${report.message}），本次继续使用旧数据目录`
      }
    } else {
      finalRoot = legacyDir
      locationWarning = '用户暂未迁移到安装目录，本次继续使用旧数据目录'
    }
  }

  app.setPath('userData', finalRoot)
  // 日志目录就绪后再往下走：任何一步炸了都有地方落盘
  initLogger(finalRoot)
  if (locationWarning) logError('data-location', new Error(locationWarning))

  // logs / reports / tmp / sources 一次建全：目录不存在会让用户以为程序没在工作
  const dataDirs = ensureDataDirs(finalRoot)
  for (const item of dataDirs.failed) {
    logError('storage-dirs', new Error(`创建 ${item.name} 目录失败：${item.error}`))
  }

  registerIpc()
  createMainWindow({ show: !startHidden })

  // 托盘：失败时内部已把 trayAvailable 置 false，关窗会退回真退出
  const trayReady = createTray({
    onQuit: () => {
      markQuitting()
      app.quit()
    }
  })
  if (!trayReady) {
    logError('tray', new Error('托盘创建失败，本次关窗将直接退出'))
  }

  // 悬浮球：配置里开着才建；关着就什么都不做
  initFloatBall()

  // 全局快捷键：游戏全屏时也能把账本叫出来。
  // 注册失败常见于被输入法或其他程序占用——降级成一句日志，不影响主流程。
  const shortcutOk = globalShortcut.register('Control+Alt+J', () => {
    toggleMainWindow()
  })
  if (!shortcutOk) {
    console.warn('[shortcut] Ctrl+Alt+J 注册失败，可能已被其他程序占用')
  }

  // 游戏进程轮询：提示用户已进游戏；退出时对聊天库做一次强制补扫，把下线前最后几秒补齐
  startGamePolling({
    onRunningChange: (running) => {
      if (running) {
        console.info('[game-process] 检测到剑网三已启动')
        notifyGameStarted()
        return
      }
      // 游戏退出：文件签名可能停在最后一刻，强制重读所有聊天库（忽略签名去重）
      try {
        chatlogIngest?.pollOnce(true)
      } catch (error) {
        logError('chatlog-ingest', error)
      }
    }
  })

  // 先起窗口再初始化数据库：库坏了也要让用户看见错误提示，而不是白屏。
  // 是否建库由"有没有配过游戏目录"决定——未配置时连库文件都不创建。
  const config = summarize(readConfig(app.getPath('userData')))
  initDatabase(config.configured)

  // 库就绪后补一次托盘摘要：托盘是先于数据库建起来的，那一刻还没有数字可显示
  refreshTraySummary()

  // 已配置就在启动时把监听挂上：用户开游戏的那一刻就该在工作，而不是等他进设置页
  if (config.configured && config.gameDir) {
    const dataDir = config.gameDir.dataDir ?? locateMyData(config.gameDir.root)
    if (dataDir) {
      // 角色心法自动识别：先挂上，启动即同步一次；之后 dungeon_stat.v3.db 一动（登录/切心法）就再同步
      schoolSync = startSchoolSync({
        dataDir,
        getDb: () => getDatabaseHandle()?.db ?? null,
        onChanged: () => notifyLedgerChanged()
      })

      // 聊天记录补账：旧的 GKP 归档采集已下线，聊天库是唯一自动入账来源。
      chatlogIngest = startChatlogIngest({
        dataDir,
        getDb: () => getDatabaseHandle()?.db ?? null,
        onLedgerChanged: () => {
          notifyLedgerChanged()
          // 补账可能刚建出新角色：立刻用在场库里的 force 给它预填心法
          schoolSync?.syncNow()
        },
        onAutoRecorded: (payload) => handleAutoRecorded(payload)
      })
      setChatlogDiagnosticsProvider(() => chatlogIngest?.diagnostics() ?? emptyChatlogDiagnostics())

      // 当前登录角色：参考 JX3TNT，用游戏进程 + SG#data + info.jx3dat + MY 日志判定
      startPresenceWatcher(dataDir)
    } else {
      console.warn('[chatlog] 配置里没有可用的 MY#DATA，本次不启动监听')
    }
  }

  app.on('activate', () => {
    // macOS：点击 Dock 图标且无窗口时重建
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

// 退出前统一置标志：window 的 close 处理器靠它区分"藏起来"和"真退出"
app.on('before-quit', () => {
  markQuitting()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  flushFloatBall()
  stopGamePolling()
  stopPresenceWatcher()
  destroyNotifyToast()
  destroyTray()
  chatlogIngest?.stop()
  chatlogIngest = null
  schoolSync?.stop()
  schoolSync = null
  closeDatabase()
})

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') return
  // 托盘在就该继续在后台跑；托盘没建起来则退出，不留一个看不见的进程
  if (!isTrayAvailable()) app.quit()
})
