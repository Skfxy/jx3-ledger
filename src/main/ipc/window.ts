import { app, ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { FloatBallState } from '@shared/types'
import { getMainWindow } from '@main/window'
import { readFloatBall } from '@main/services/app-config'
import {
  createFloatBall,
  moveFloatBall,
  popupFloatBallMenu,
  setFloatBallEnabled,
  toggleMainWindow
} from '@main/services/float-ball'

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

  // 悬浮球（E05-S3）：渲染层只说「点了 / 拖了多远 / 关掉」，坐标换算与落盘都在主进程
  ipcMain.handle(IPC.FLOATBALL_GET, (): FloatBallState => createFloatBall(app.getPath('userData')))

  ipcMain.handle(IPC.FLOATBALL_SET_ENABLED, (_event, enabled: unknown): FloatBallState => {
    return setFloatBallEnabled(app.getPath('userData'), enabled === true)
  })

  ipcMain.handle(IPC.FLOATBALL_MOVE, (_event, delta: unknown): FloatBallState => {
    // 位移必须是有限数：NaN 会把窗口扔到屏幕外，而且用户再也点不到
    const value = (delta ?? {}) as { dx?: unknown; dy?: unknown }
    const dx = Number(value.dx)
    const dy = Number(value.dy)
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      return createFloatBall(app.getPath('userData'))
    }
    return moveFloatBall(dx, dy)
  })

  ipcMain.on(IPC.FLOATBALL_CLICK, () => {
    toggleMainWindow()
  })

  ipcMain.on(IPC.FLOATBALL_MENU, () => {
    popupFloatBallMenu()
  })
}

/** 启动时按配置把球建起来；关闭状态什么都不做 */
export function initFloatBall(): void {
  const config = readFloatBall(app.getPath('userData'))
  if (!config.enabled) return
  createFloatBall(app.getPath('userData'))
}
