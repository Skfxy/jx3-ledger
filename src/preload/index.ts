import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type {
  AppInfo,
  ConfigSummary,
  EnvReportResult,
  ErrorLogInfo,
  ErrorReportInput,
  GameDirInspection,
  LaunchSettings,
  LedgerRowData,
  LedgerSummary,
  SaveGameDirResult
} from '@shared/types'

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
      ipcRenderer.invoke(IPC.APP_OPEN_PATH, target),
    /** 开机自启的当前状态（现读系统，不是缓存的标志位） */
    getLaunchSettings: (): Promise<LaunchSettings> => ipcRenderer.invoke(IPC.APP_LAUNCH_GET),
    /** 开启 / 关闭开机自启，返回操作后的真实状态 */
    setLaunchAtLogin: (enabled: boolean): Promise<LaunchSettings> =>
      ipcRenderer.invoke(IPC.APP_LAUNCH_SET, enabled)
  },
  config: {
    /** 当前是否已配置、有哪些目录 */
    get: (): Promise<ConfigSummary> => ipcRenderer.invoke(IPC.CONFIG_GET),
    /** 弹系统目录选择框；用户取消返回 null */
    pickDirectory: (): Promise<string | null> => ipcRenderer.invoke(IPC.CONFIG_PICK_DIRECTORY),
    /** 检查一个目录：定位 MY#DATA + 五项校验，不落盘 */
    inspectDir: (target: string): Promise<GameDirInspection> =>
      ipcRenderer.invoke(IPC.CONFIG_INSPECT_DIR, target),
    /** 保存（或覆盖）唯一的游戏目录 */
    saveGameDir: (input: { root: string; label?: string }): Promise<SaveGameDirResult> =>
      ipcRenderer.invoke(IPC.CONFIG_SAVE_GAME_DIR, input),
    /** 清除游戏目录配置（历史账本不受影响） */
    clearGameDir: (): Promise<SaveGameDirResult> => ipcRenderer.invoke(IPC.CONFIG_CLEAR_GAME_DIR)
  },
  report: {
    /** 生成环境检测报告；只读游戏目录，报告落在应用数据目录 */
    generate: (): Promise<EnvReportResult> => ipcRenderer.invoke(IPC.REPORT_GENERATE)
  },
  ledger: {
    /** 账本列表（已 join 角色信息） */
    list: (): Promise<LedgerRowData[]> => ipcRenderer.invoke(IPC.LEDGER_LIST),
    /** 账本汇总（只算未排除的场次） */
    summary: (): Promise<LedgerSummary> => ipcRenderer.invoke(IPC.LEDGER_SUMMARY),
    /**
     * 订阅"账本变了"。返回取消订阅函数——组件卸载必须调，否则热更新会叠加监听。
     * 只把回调透出去，不把 event 对象给渲染层。
     */
    onChanged: (handler: () => void): (() => void) => {
      const listener = (): void => handler()
      ipcRenderer.on(IPC.LEDGER_CHANGED, listener)
      return () => {
        ipcRenderer.removeListener(IPC.LEDGER_CHANGED, listener)
      }
    }
  },
  log: {
    /** 把一条错误交给主进程落盘，返回日志文件路径 */
    report: (input: ErrorReportInput): Promise<{ ok: boolean; path: string | null }> =>
      ipcRenderer.invoke(IPC.LOG_REPORT, input),
    /** 日志目录与最近几个日志文件 */
    getInfo: (): Promise<ErrorLogInfo> => ipcRenderer.invoke(IPC.LOG_GET_INFO)
  },
  window: {
    minimize: (): void => ipcRenderer.send(IPC.WINDOW_MINIMIZE),
    toggleMaximize: (): void => ipcRenderer.send(IPC.WINDOW_TOGGLE_MAXIMIZE),
    close: (): void => ipcRenderer.send(IPC.WINDOW_CLOSE)
  },
  nav: {
    /**
     * 托盘菜单要点"打开账本"时，主进程会推一个路由过来。
     * 同样返回取消订阅函数，组件卸载必须调。
     */
    onGo: (handler: (path: string) => void): (() => void) => {
      const listener = (_event: unknown, path: string): void => handler(path)
      ipcRenderer.on(IPC.NAV_GO, listener)
      return () => {
        ipcRenderer.removeListener(IPC.NAV_GO, listener)
      }
    }
  }
}

export type ElectronAPI = typeof api

contextBridge.exposeInMainWorld('electronAPI', api)
