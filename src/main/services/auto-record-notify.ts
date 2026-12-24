import { Notification, shell } from 'electron'
import { APP_DISPLAY_NAME } from '@shared/constants'
import { IPC } from '@shared/ipc-channels'
import { formatAutoRecordedMessage } from '@shared/auto-record'
import type { AutoRecordedPayload } from '@shared/types'
import { showTrayBalloon } from '@main/services/tray'
import { getMainWindow } from '@main/window'

/**
 * 自动记账成功提示。
 *
 * - 提示音：通知主窗口渲染层播放合成提示音，避免依赖 Windows 通知声音设置；
 * - 文字提示：与角色登录完全一致，使用 Windows 托盘气泡显示在屏幕右下角
 *   （`tray.displayBalloon`，即 `notifyRoleDetected` 同款机制）；
 * - 托盘不可用时才退回系统通知。
 */
function sendToMainWindow(channel: string, payload?: unknown): boolean {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return false
  const send = (): void => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', send)
  } else {
    send()
  }
  return true
}

export function handleAutoRecorded(payload: AutoRecordedPayload): void {
  // 提示音与窗口焦点无关：在后台/托盘/最小化时也要响
  if (!sendToMainWindow(IPC.LEDGER_PLAY_NOTIFY_SOUND)) {
    try {
      // 主窗口意外不存在时的兜底提示音
      shell.beep()
    } catch {
      // ignore
    }
  }

  const body = formatAutoRecordedMessage(payload)
  const title = `${APP_DISPLAY_NAME} · 记账成功`

  // 与角色登录一致：Windows 托盘气泡，固定显示在屏幕右下角
  if (showTrayBalloon(title, body)) return

  if (!Notification.isSupported()) return
  try {
    new Notification({ title, body, silent: true }).show()
  } catch (error) {
    console.warn('[auto-record] 系统通知失败:', error)
  }
}