import { app, BrowserWindow, shell } from 'electron'
import { join } from 'node:path'
import type { AppInfo } from '@shared/types'
import { WINDOW_DEFAULT } from '@shared/constants'
import { getDatabaseStatus } from '@main/database/runtime'

/** 主窗口引用，供 IPC 与后续托盘逻辑使用 */
let mainWindow: BrowserWindow | null = null

export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}

export function createMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show()
    mainWindow.focus()
    return mainWindow
  }

  const win = new BrowserWindow({
    ...WINDOW_DEFAULT,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f5f6f8',
    title: '剑网三副本账本',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  // 首帧渲染完成再显示，避免白屏闪烁
  win.once('ready-to-show', () => {
    win.show()
  })

  win.on('closed', () => {
    mainWindow = null
  })

  // 所有外链一律交给系统浏览器，应用内不开新窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // 禁止应用内导航到非本地地址
  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    if (url.startsWith('file://')) return
    event.preventDefault()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow = win
  return win
}

/** 汇总应用信息，供"关于"与诊断使用 */
export function collectAppInfo(): AppInfo {
  return {
    name: app.getName(),
    version: __APP_VERSION__,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    userDataPath: app.getPath('userData'),
    database: getDatabaseStatus()
  }
}
