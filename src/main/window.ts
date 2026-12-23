import { app, BrowserWindow, shell } from 'electron'
import { join } from 'node:path'
import type { AppInfo } from '@shared/types'
import { APP_DISPLAY_NAME, WINDOW_DEFAULT } from '@shared/constants'
import { getDatabaseStatus } from '@main/database/runtime'
import { shouldHideOnClose } from '@main/services/close-behavior'

/** 主窗口引用，供 IPC 与托盘逻辑使用 */
let mainWindow: BrowserWindow | null = null
/** 是否正在真的退出：关窗只在它之外才 hide */
let quitting = false
/** 托盘是否可用：托盘没建起来时关窗必须真退出，否则用户关不掉程序 */
let trayAvailable = false

export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}

export function markQuitting(): void {
  quitting = true
}

export function isQuitting(): boolean {
  return quitting
}

export function setTrayAvailable(value: boolean): void {
  trayAvailable = value
}

export function isTrayAvailable(): boolean {
  return trayAvailable
}

export interface CreateWindowOptions {
  /** false 时窗口照建但不显示（`--hidden` 启动用），托盘点开是秒开 */
  show?: boolean
}

export function createMainWindow(options: CreateWindowOptions = {}): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (options.show !== false) {
      mainWindow.show()
      mainWindow.focus()
    }
    return mainWindow
  }

  const shouldShow = options.show !== false

  const win = new BrowserWindow({
    ...WINDOW_DEFAULT,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f5f6f8',
    // 打包后窗口/任务栏图标来自 exe 资源；dev 下补上设计图标，避免一直显示 Electron 默认图标
    ...(app.isPackaged ? {} : { icon: join(__dirname, '../../build/icon.ico') }),
    title: APP_DISPLAY_NAME,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // 自动记账提示音需要在窗口隐藏到托盘时也能立即播放，不依赖用户手势或后台节流
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false
    }
  })

  // 首帧渲染完成再显示，避免白屏闪烁；`--hidden` 启动时连这一下都不显示
  win.once('ready-to-show', () => {
    if (shouldShow) win.show()
  })

  /**
   * 关窗 = 收进托盘。真正退出只有两条路：托盘菜单「退出」和系统关机，
   * 两者都会先 markQuitting()，所以这里看到 quitting 就放行。
   * 托盘不可用时必须放行，否则用户会遇到"窗口关了但进程还活着"。
   */
  win.on('close', (event) => {
    if (!shouldHideOnClose({ quitting, trayAvailable })) return
    event.preventDefault()
    win.hide()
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

/** 从托盘/第二个实例唤起窗口：没有就建，最小化就还原 */
export function showMainWindow(): BrowserWindow {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : createMainWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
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
