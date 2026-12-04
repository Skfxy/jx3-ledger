import type { ElectronAPI } from './index'

declare global {
  interface Window {
    /** 由 preload 通过 contextBridge 注入 */
    electronAPI: ElectronAPI
  }
}

export {}
