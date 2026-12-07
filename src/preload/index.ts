import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { AppInfo, ConfigSummary, GameDirInspection, SaveGameDirResult } from '@shared/types'

/**
 * 渲染进程唯一可见的桥。
 *
 * 铁律：这里只暴露"具体方法"，不暴露 ipcRenderer 本身，
 * 也不提供 invoke(channel, ...) 这类万能入口。
 */
const api = {
  app: {
    getInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IPC.APP_GET_INFO),
    openPath: (target: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke(IPC.APP_OPEN_PATH, target)
  },
  config: {
    /** 当前是否已配置、有哪些目录 */
    get: (): Promise<ConfigSummary> => ipcRenderer.invoke(IPC.CONFIG_GET),
    /** 弹系统目录选择框；用户取消返回 null */
    pickDirectory: (): Promise<string | null> => ipcRenderer.invoke(IPC.CONFIG_PICK_DIRECTORY),
    /** 检查一个目录：定位 MY#DATA + 五项校验，不落盘 */
    inspectDir: (target: string): Promise<GameDirInspection> =>
      ipcRenderer.invoke(IPC.CONFIG_INSPECT_DIR, target),
    /** 保存一个游戏目录 */
    saveGameDir: (input: { root: string; label?: string }): Promise<SaveGameDirResult> =>
      ipcRenderer.invoke(IPC.CONFIG_SAVE_GAME_DIR, input),
    /** 修改已存在的目录：换路径和/或改名 */
    updateGameDir: (input: { id: string; root?: string; label?: string }): Promise<SaveGameDirResult> =>
      ipcRenderer.invoke(IPC.CONFIG_UPDATE_GAME_DIR, input),
    /** 删除一个目录（只动配置，历史账本不受影响） */
    removeGameDir: (id: string): Promise<SaveGameDirResult> =>
      ipcRenderer.invoke(IPC.CONFIG_REMOVE_GAME_DIR, { id })
  },
  window: {
    minimize: (): void => ipcRenderer.send(IPC.WINDOW_MINIMIZE),
    toggleMaximize: (): void => ipcRenderer.send(IPC.WINDOW_TOGGLE_MAXIMIZE),
    close: (): void => ipcRenderer.send(IPC.WINDOW_CLOSE)
  }
}

export type ElectronAPI = typeof api

contextBridge.exposeInMainWorld('electronAPI', api)
