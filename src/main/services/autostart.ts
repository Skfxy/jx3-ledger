import { app } from 'electron'
import type { LaunchSettings } from '@shared/types'
import { logError } from '@main/services/logger'
import { HIDDEN_ARG } from '@main/services/startup'

/**
 * 开机自启（E01-S8）。
 *
 * 两条例线：
 * 1. 状态永远从系统回读，不在 config.json 里存一份「我觉得开了」；
 * 2. 注册时带 `--hidden`，开机拉起的是"静默进托盘"，不是"当着你面弹窗"。
 *
 * Windows 上 `getLoginItemSettings` 必须收到与 `setLoginItemSettings` 同一组
 * `path` / `args` 才能对上注册表里那一条，否则无论开没开都读回 false。
 */

/** 静默启动参数：主进程据此不显示主窗口（定义在 startup 里，便于单测） */
export { HIDDEN_ARG }

function loginItemQuery(): { path: string; args: string[] } {
  return { path: process.execPath, args: [HIDDEN_ARG] }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 开发模式下 `process.execPath` 是 electron.exe，注册进去等于「开机启动一个空壳 Electron」，
 * 所以直接告诉界面不可用，连注册表都不碰。
 */
export function readLaunchState(): LaunchSettings {
  if (!app.isPackaged) {
    return {
      supported: false,
      openAtLogin: false,
      reason: '开发模式下无法注册开机自启，安装版才生效'
    }
  }

  try {
    const settings = app.getLoginItemSettings(loginItemQuery())
    return { supported: true, openAtLogin: settings.openAtLogin }
  } catch (error) {
    logError('autostart', error)
    return { supported: false, openAtLogin: false, reason: `读取启动项失败：${reasonOf(error)}` }
  }
}

/**
 * 开启 / 关闭自启。写完之后一定再读一次：注册表被安全软件拦下时，
 * `setLoginItemSettings` 本身不报错，只有回读能发现没生效。
 */
export function setLaunchAtLogin(enabled: boolean): LaunchSettings {
  if (!app.isPackaged) return readLaunchState()

  try {
    app.setLoginItemSettings({ openAtLogin: enabled, ...loginItemQuery() })
  } catch (error) {
    logError('autostart', error, { enabled })
    return { supported: false, openAtLogin: false, reason: `写入启动项失败：${reasonOf(error)}` }
  }

  const after = readLaunchState()
  if (after.supported && after.openAtLogin !== enabled) {
    return {
      ...after,
      reason: enabled
        ? '系统没有接受这次设置，可能被安全软件拦下了'
        : '系统里仍能找到这个启动项，可能需要手动清理'
    }
  }
  console.info(`[autostart] 开机自启已${enabled ? '开启' : '关闭'}`)
  return after
}
