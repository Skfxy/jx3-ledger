import { app, BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc-channels'
import type { AutoRecordedPayload } from '@shared/types'
import { readFloatBall } from '@main/services/app-config'

/**
 * 自动记账成功的置顶文字提示条。
 *
 * 为什么需要独立小窗：玩家打本时主窗口通常收在托盘、游戏全屏在前台，
 * 应用内 toast 看不到，Windows 系统通知又可能被通知设置/专注模式拦掉。
 * 这里用一个不抢焦点、置顶到 screen-saver 层级的透明小窗，始终把文字送到眼前。
 */

const TOAST_WIDTH = 440
const TOAST_HEIGHT = 92
const TOAST_DURATION_MS = 6500

let toastWindow: BrowserWindow | null = null
let hideTimer: NodeJS.Timeout | null = null

function computeBounds(): { x: number; y: number; width: number; height: number } {
  try {
    const ball = readFloatBall(app.getPath('userData'))
    const ballX = ball.x
    const ballY = ball.y
    if (
      ball.enabled &&
      typeof ballX === 'number' &&
      typeof ballY === 'number' &&
      Number.isFinite(ballX) &&
      Number.isFinite(ballY)
    ) {
      const display = screen.getDisplayNearestPoint({ x: ballX + 28, y: ballY + 28 })
      const area = display.workArea
      let x = ballX - TOAST_WIDTH - 12
      if (x < area.x + 8) x = ballX + 56 + 12
      let y = Math.round(ballY + 28 - TOAST_HEIGHT / 2)
      x = Math.min(Math.max(x, area.x + 8), area.x + area.width - TOAST_WIDTH - 8)
      y = Math.min(Math.max(y, area.y + 8), area.y + area.height - TOAST_HEIGHT - 8)
      return { x, y, width: TOAST_WIDTH, height: TOAST_HEIGHT }
    }
  } catch {
    // 读悬浮球位置失败就退到右下角
  }

  const area = screen.getPrimaryDisplay().workArea
  return {
    x: area.x + area.width - TOAST_WIDTH - 24,
    y: area.y + area.height - TOAST_HEIGHT - 24,
    width: TOAST_WIDTH,
    height: TOAST_HEIGHT
  }
}

function createToastWindow(): BrowserWindow {
  if (toastWindow && !toastWindow.isDestroyed()) return toastWindow

  const win = new BrowserWindow({
    ...computeBounds(),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    // 不抢聚焦：游戏全屏时弹出提示也不会把游戏切到后台
    focusable: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setSkipTaskbar(true)

  win.on('closed', () => {
    if (toastWindow === win) toastWindow = null
  })

  toastWindow = win
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void win.loadURL(`${devUrl}#/notify-toast`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: '/notify-toast' })
  }
  return win
}

/** 显示一次文字提示；返回是否成功（失败时调用方退回系统通知/托盘气泡） */
export function showAutoRecordedToast(payload: AutoRecordedPayload): boolean {
  try {
    const win = createToastWindow()
    win.setBounds(computeBounds())

    const deliver = (): void => {
      if (win.isDestroyed()) return
      win.webContents.send(IPC.LEDGER_AUTO_RECORDED_TOAST, payload)
      win.setAlwaysOnTop(true, 'screen-saver')
      win.showInactive()
      if (hideTimer) clearTimeout(hideTimer)
      hideTimer = setTimeout(() => {
        hideTimer = null
        if (!win.isDestroyed()) win.hide()
      }, TOAST_DURATION_MS)
    }

    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', deliver)
    } else {
      deliver()
    }
    return true
  } catch (error) {
    console.warn('[notify-toast] 创建提示条失败:', error)
    return false
  }
}

export function dismissNotifyToast(): void {
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
  if (toastWindow && !toastWindow.isDestroyed()) toastWindow.hide()
}

export function destroyNotifyToast(): void {
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
  const win = toastWindow
  toastWindow = null
  if (win && !win.isDestroyed()) win.destroy()
}