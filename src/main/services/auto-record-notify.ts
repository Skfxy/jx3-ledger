import { Notification } from 'electron'
import { APP_DISPLAY_NAME } from '@shared/constants'
import { IPC } from '@shared/ipc-channels'
import { formatAutoRecordedMessage } from '@shared/auto-record'
import type { AutoRecordedPayload } from '@shared/types'
import { showTrayBalloon } from '@main/services/tray'
import { getMainWindow, showMainWindow } from '@main/window'

/**
 * 自动记账成功提示。
 *
 * - 主窗口可见且聚焦：推给渲染层用应用内 `ElMessage.success`，不重复弹系统通知；
 * - 主窗口隐藏/失焦/最小化：发 Windows 系统通知，点击后打开对应场次详情；
 * - 系统通知不可用：退回托盘气泡。
 */
export function handleAutoRecorded(payload: AutoRecordedPayload): void {
  const win = getMainWindow()
  const visibleAndFocused =
    !!win &&
    !win.isDestroyed() &&
    win.isVisible() &&
    !win.isMinimized() &&
    win.isFocused()

  if (visibleAndFocused) {
    win.webContents.send(IPC.LEDGER_AUTO_RECORDED, payload)
    return
  }

  const body = formatAutoRecordedMessage(payload)
  if (Notification.isSupported()) {
    try {
      const notification = new Notification({ title: APP_DISPLAY_NAME, body })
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