import { Notification, shell } from 'electron'
import { APP_DISPLAY_NAME } from '@shared/constants'
import { IPC } from '@shared/ipc-channels'
import { formatAutoRecordedMessage } from '@shared/auto-record'
import type { AutoRecordedPayload } from '@shared/types'
import { showTrayBalloon } from '@main/services/tray'
import { getMainWindow, showMainWindow } from '@main/window'

/**
 * 自动记账成功提示。
 *
 * - 提示音：始终通知主窗口渲染层播放合成提示音，避免依赖 Windows 通知声音设置；
 * - 主窗口可见且聚焦：推给渲染层用应用内 `ElMessage.success`，不重复弹系统通知；
 * - 主窗口隐藏/失焦/最小化：发静音 Windows 系统通知（避免与自带提示音重叠），点击打开场次；
 * - 系统通知不可用：退回托盘气泡。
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
  const win = getMainWindow()
  const visibleAndFocused =
    !!win &&
    !win.isDestroyed() &&
    win.isVisible() &&
    !win.isMinimized() &&
    win.isFocused()

  // 提示音与窗口焦点无关：在后台/托盘/最小化时也要响
  if (!sendToMainWindow(IPC.LEDGER_PLAY_NOTIFY_SOUND)) {
    try {
      // 主窗口意外不存在时的兜底提示音
      shell.beep()
    } catch {
      // ignore
    }
  }

  if (visibleAndFocused) {
    sendToMainWindow(IPC.LEDGER_AUTO_RECORDED, payload)
    return
  }

  const body = formatAutoRecordedMessage(payload)
  if (Notification.isSupported()) {
    try {
      const notification = new Notification({
        title: APP_DISPLAY_NAME,
        body,
        silent: true
      })
      notification.on('click', () => navigateToRaid(payload.raidId))
      notification.show()
      return
    } catch (error) {
      console.warn('[auto-record] 系统通知失败，退回托盘气泡:', error)
    }
  }

  showTrayBalloon(APP_DISPLAY_NAME, body)
}

function navigateToRaid(raidId: number): void {
  const win = showMainWindow()
  const path = `/raid/${raidId}`
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', () => {
      win.webContents.send(IPC.NAV_GO, path)
    })
    return
  }
  win.webContents.send(IPC.NAV_GO, path)
}