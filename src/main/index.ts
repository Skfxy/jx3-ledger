import { app, BrowserWindow } from 'electron'
import { APP_ID } from '@shared/constants'
import { registerIpc } from '@main/ipc'
import { createMainWindow, getMainWindow } from '@main/window'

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

  app.on('activate', () => {
    // macOS：点击 Dock 图标且无窗口时重建
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
