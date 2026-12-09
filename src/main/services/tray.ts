import { app, Menu, nativeImage, Tray } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc-channels'
import { getDatabaseHandle } from '@main/database/runtime'
import { formatTodayLabel } from '@main/services/ledger-format'
import { getTodaySummary } from '@main/services/ledger-store'
import { logError } from '@main/services/logger'
import { setTrayAvailable, showMainWindow } from '@main/window'

/**
 * 托盘（E01-S8）。
 *
 * 托盘是这个工具"能不能一直在"的物理载体：关窗只是把它收进这里，进程、监听、轮询继续跑。
 *
 * 两条硬规则：
 * - 菜单里的今日数字**每次右键现算**，不缓存——用户刚打完一场，展开就该是新数；
 * - 托盘创建失败必须让 `setTrayAvailable(false)`，让关窗退回真退出：
 *   宁可丢常驻，也不能让程序变成关不掉也杀不干净的僵尸。
 */

let tray: Tray | null = null
let quitHandler: (() => void) | null = null

function trayIconPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'tray.png')
    : join(app.getAppPath(), 'resources', 'tray.png')
}

/** 今日起点按本地时区算，SQL 那边只负责比较，日期边界不在数据库里猜 */
function todayStartIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
}

function summaryLabel(): string {
  const handle = getDatabaseHandle()
  if (!handle) return '账本未就绪 · 去设置看看'

  try {
    return formatTodayLabel(getTodaySummary(handle.db, todayStartIso()))
  } catch (error) {
    logError('tray', error)
    return '今日数据读取失败'
  }
}

function navigate(path: string): void {
  const win = showMainWindow()
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', () => {
      win.webContents.send(IPC.NAV_GO, path)
    })
    return
  }
  win.webContents.send(IPC.NAV_GO, path)
}

function buildMenu(): Menu {
  return Menu.buildFromTemplate([
    // 只是信息，不可点
    { label: summaryLabel(), enabled: false },
    { type: 'separator' },
    { label: '打开账本', click: () => navigate('/ledger') },
    { label: '设置', click: () => navigate('/settings') },
    { type: 'separator' },
    {
      label: '退出',
      click: () => quitHandler?.()
    }
  ])
}

export interface TrayOptions {
  /** 点「退出」时走这里的逻辑：置退出标志再 app.quit() */
  onQuit: () => void
}

/** 建托盘。返回是否成功——失败时调用方要让关窗行为退回真退出 */
export function createTray(options: TrayOptions): boolean {
  quitHandler = options.onQuit
  if (tray) return true

  const iconPath = trayIconPath()
  try {
    const icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) throw new Error(`托盘图标读不到：${iconPath}`)

    tray = new Tray(icon)
    tray.setToolTip('剑网三副本账本')
    // 不用 setContextMenu：那样菜单只在创建时算一次，今日数字会一直停在启动那一刻
    tray.on('right-click', () => {
      tray?.popUpContextMenu(buildMenu())
    })
    tray.on('click', () => {
      showMainWindow()
    })
    tray.on('double-click', () => {
      showMainWindow()
    })

    setTrayAvailable(true)
    console.info('[tray] 托盘已就绪')
    return true
  } catch (error) {
    logError('tray', error)
    tray = null
    setTrayAvailable(false)
    return false
  }
}

/** 检测到游戏启动时提一句；不弹窗抢焦点 */
export function notifyGameStarted(): void {
  if (!tray) return
  try {
    if (process.platform === 'win32') {
      tray.displayBalloon({
        title: '剑网三副本账本',
        content: '已检测到剑网三，这场打完会自动记账',
        iconType: 'info'
      })
      return
    }
    tray.setToolTip('剑网三副本账本 · 已检测到游戏')
  } catch (error) {
    // 气泡提示失败不影响主流程，最多是少一句通知
    console.warn('[tray] 气泡提示失败:', error)
  }
}

/** 菜单里的数字变了就重建一次；没有托盘时什么也不做 */
export function refreshTraySummary(): void {
  if (!tray) return
  tray.setToolTip(`剑网三副本账本 · ${summaryLabel()}`)
}

export function destroyTray(): void {
  if (!tray) return
  tray.destroy()
  tray = null
  setTrayAvailable(false)
}
