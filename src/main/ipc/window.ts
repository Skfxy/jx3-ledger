import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import { getMainWindow } from '@main/window'

/** 窗口控制 IPC：最小化 / 最大化切换 / 关闭 */
export function registerWindowIpc(): void {
  ipcMain.on(IPC.WINDOW_MINIMIZE, () => {
    getMainWindow()?.minimize()
  })

  ipcMain.on(IPC.WINDOW_TOGGLE_MAXIMIZE, () => {
    const win = getMainWindow()
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })

  // 标题栏的 × 只是把窗口收起来：进程、监听、轮询都要继续。
  // 真退出走托盘菜单，那里会先 markQuitting()。
  ipcMain.on(IPC.WINDOW_CLOSE, () => {
    getMainWindow()?.close()
  })
}
