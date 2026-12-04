import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { AppInfo, CollectorState } from '@shared/types'

/**
 * 应用级状态。
 * 只放 UI 与运行环境相关的东西；业务数据在各自的 store 里（M2 之后再加）。
 */
export const useAppStore = defineStore('app', () => {
  /** 侧边栏折叠状态 */
  const sidebarCollapsed = ref(false)

  /** 应用与运行环境信息，由 preload 桥获取 */
  const appInfo = ref<AppInfo | null>(null)

  /**
   * 采集层状态。框架阶段固定为 unconfigured，
   * 接入 FR-00 的目录配置后由主进程推送真实状态。
   */
  const collectorState = ref<CollectorState>('unconfigured')

  function toggleSidebar(): void {
    sidebarCollapsed.value = !sidebarCollapsed.value
  }

  async function loadAppInfo(): Promise<void> {
    appInfo.value = await window.electronAPI.app.getInfo()
  }

  function setCollectorState(state: CollectorState): void {
    collectorState.value = state
  }

  return {
    sidebarCollapsed,
    appInfo,
    collectorState,
    toggleSidebar,
    loadAppInfo,
    setCollectorState
  }
})
