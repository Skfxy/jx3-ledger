import { app, BrowserWindow, Menu, screen } from 'electron'
import { join } from 'node:path'
import type { FloatBallState } from '@shared/types'
import { readFloatBall, writeFloatBall } from './app-config'
import { IPC } from '@shared/ipc-channels'
import { showMainWindow, getMainWindow } from '@main/window'
import { getCurrentRoleInfo } from './current-role-runtime'
import { clampToVisible, defaultPosition, type Rect } from './float-ball-geometry'

/**
 * 桌面悬浮球（E05-S3）。
 *
 * 三条硬要求决定了这里的写法：
 * 1）不抢焦点（INV-8）——`focusable: false`，点击它游戏仍是前台；
 * 2）压住无边框全屏——`screen-saver` 层级 + `setVisibleOnAllWorkspaces`；
 * 3）位置要记得住——拖动松手 500ms 后落盘，重启回原位。
 *
 * 所有窗口操作都在主进程：渲染层只发「我点了」「我拖了多远」，不碰坐标之外的任何东西。
 */

const BALL_SIZE = 56
const SAVE_DELAY = 500

let ball: BrowserWindow | null = null
let saveTimer: NodeJS.Timeout | null = null
let pending: { x: number; y: number } | null = null
let baseDirForSave = ''

function workAreas(): Rect[] {
  const primary = screen.getPrimaryDisplay()
  const others = screen.getAllDisplays().filter((display) => display.id !== primary.id)
  // 约定 areas[0] 是主屏：位置彻底找不到时用它兜底
  return [primary, ...others].map((display) => ({
    x: display.workArea.x,
    y: display.workArea.y,
    width: display.workArea.width,
    height: display.workArea.height
  }))
}

function currentState(): FloatBallState {
  const config = readFloatBall(baseDirForSave)
  const areas = workAreas()
  const fallback = defaultPosition(BALL_SIZE, areas[0])
  const saved =
    typeof config.x === 'number' && typeof config.y === 'number'
      ? { x: config.x, y: config.y }
      : fallback
  const position = clampToVisible(saved, BALL_SIZE, areas)
  return { enabled: config.enabled, x: position.x, y: position.y }
}

function flush(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  const position = pending
  pending = null
  if (!position || !baseDirForSave) return
  try {
    const config = readFloatBall(baseDirForSave)
    writeFloatBall(baseDirForSave, { ...config, ...position })
  } catch (error) {
    // 写配置失败不该影响球在屏幕上的位置，只落一条日志
    console.warn('[float-ball] 保存位置失败:', error)
  }
}

function scheduleSave(position: { x: number; y: number }): void {
  pending = position
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(flush, SAVE_DELAY)
}

function loadBallWindow(win: BrowserWindow): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void win.loadURL(`${devUrl}#/float-ball`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: '/float-ball' })
  }
}

export function createFloatBall(baseDir: string): FloatBallState {
  baseDirForSave = baseDir
  const state = currentState()
  if (!state.enabled) return state
  if (ball && !ball.isDestroyed()) {
    screenBall(state)
    return state
  }

  const win = new BrowserWindow({
    width: BALL_SIZE,
    height: BALL_SIZE,
    x: state.x,
    y: state.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    // 关键：不可聚焦，点它游戏不会掉到后台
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
  // 球不该出现在 Alt+Tab 与任务视图里
  win.setSkipTaskbar(true)

  // 必须先把 ball 指向新窗口再加载：load 发生在下一帧，首次创建时 ball 还是 null
  ball = win
  loadBallWindow(win)

  win.on('closed', () => {
    if (ball === win) ball = null
  })

  screenBall(state)
  return state
}

function screenBall(state: FloatBallState): void {
  if (!ball || ball.isDestroyed()) return
  ball.setBounds({ x: state.x, y: state.y, width: BALL_SIZE, height: BALL_SIZE })
}

export function destroyFloatBall(): void {
  flush()
  const win = ball
  ball = null
  if (win && !win.isDestroyed()) win.destroy()
}

/**
 * 设置页开关：立即生效，不要求用户重启。
 *
 * 顺序很关键：createFloatBall 会重新读配置，如果先把 enabled 写成 true 再建窗口，
 * 它读到的还是旧配置 false 就直接 return 了——表现就是"开关打开了但球永远不出来"。
 * 所以先把 enabled + 夹取后的位置落盘，再调 createFloatBall。
 */
export function setFloatBallEnabled(baseDir: string, enabled: boolean): FloatBallState {
  baseDirForSave = baseDir
  const config = readFloatBall(baseDir)
  const current = currentState()
  if (enabled) {
    writeFloatBall(baseDir, { ...config, enabled: true, x: current.x, y: current.y })
    return createFloatBall(baseDir)
  }

  destroyFloatBall()
  writeFloatBall(baseDir, { ...config, enabled: false })
  const state = currentState()
  return { ...state, enabled: false }
}

/**
 * 拖动：渲染层只发位移（CSS px = DIP），这里换 setBounds。
 * 每帧都发也不会抖——setBounds 在同步拖动时是系统级移动，比改窗口内容便宜。
 */
export function moveFloatBall(dx: number, dy: number): FloatBallState {
  const state = currentState()
  if (!ball || ball.isDestroyed()) return state

  const bounds = ball.getBounds()
  const next = clampToVisible(
    { x: bounds.x + Math.round(dx), y: bounds.y + Math.round(dy) },
    BALL_SIZE,
    workAreas()
  )
  ball.setBounds({ x: next.x, y: next.y, width: BALL_SIZE, height: BALL_SIZE })
  scheduleSave(next)
  return { enabled: true, ...next }
}

/** 单击：显示 / 隐藏主窗口。不 focus 球，所以游戏仍是前台 */
export function toggleMainWindow(): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
    win.hide()
    return
  }
  showMainWindow()
}

/** 右键菜单：和托盘同风格，多一个「隐藏悬浮球」 */
export function popupFloatBallMenu(): void {
  if (!ball || ball.isDestroyed()) return
  const role = getCurrentRoleInfo()
  const roleLabel = role
    ? `当前角色：${role.name}·${role.server}${role.school ? ` · ${role.school}` : ''}`
    : '当前角色：未检测到在线角色'
  const menu = Menu.buildFromTemplate([
    { label: roleLabel, enabled: false },
    { type: 'separator' },
    { label: '打开账本', click: () => showMainWindow() },
    {
      label: '设置',
      click: () => {
        const win = showMainWindow()
        win.webContents.send(IPC.NAV_GO, '/settings')
      }
    },
    { type: 'separator' },
    {
      label: '隐藏悬浮球',
      click: () => {
        if (!baseDirForSave) return
        setFloatBallEnabled(baseDirForSave, false)
      }
    },
    {
      label: '退出',
      click: () => {
        app.quit()
      }
    }
  ])
  menu.popup({ window: ball })
}

/** 退出前把还没落盘的位置写完 */
export function flushFloatBall(): void {
  flush()
}
