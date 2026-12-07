import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  AppInfo,
  CollectorState,
  ConfigSummary,
  GameDirInspection,
  SaveGameDirResult
} from '@shared/types'

/**
 * 应用级状态。
 * 只放 UI 与运行环境相关的东西；业务数据在各自的 store 里（M2 之后再加）。
 */
export const useAppStore = defineStore('app', () => {
  /** 侧边栏折叠状态 */
  const sidebarCollapsed = ref(false)

  /** 应用与运行环境信息，由 preload 桥获取 */
  const appInfo = ref<AppInfo | null>(null)

  /** 配置摘要：是否配过目录、配了哪些。null 表示还没读 */
  const config = ref<ConfigSummary | null>(null)

  /**
   * 本次会话里用户主动点了"暂不配置"。
   * 只影响本会话的路由拦截，不落盘——下次启动仍然会把人领回向导。
   */
  const wizardCancelled = ref(false)

  /** 采集层状态，由配置摘要驱动；watcher 接入前只有"未配置 / 待机"两种 */
  const collectorState = computed<CollectorState>(
    () => config.value?.collectorState ?? 'unconfigured'
  )

  const configured = computed(() => config.value?.configured ?? false)

  function toggleSidebar(): void {
    sidebarCollapsed.value = !sidebarCollapsed.value
  }

  async function loadAppInfo(): Promise<void> {
    appInfo.value = await window.electronAPI.app.getInfo()
  }

  /** 拉一次配置摘要。失败不抛给组件，按未配置处理——界面宁可保守也不能白屏 */
  async function loadConfig(): Promise<void> {
    try {
      config.value = await window.electronAPI.config.get()
    } catch (error) {
      console.error('[config] 读取配置摘要失败:', error)
      config.value = { configured: false, gameDirs: [], collectorState: 'unconfigured' }
    }
  }

  async function pickGameDir(): Promise<string | null> {
    return window.electronAPI.config.pickDirectory()
  }

  /** 检查目录（定位 MY#DATA + 五项校验）。失败不抛给组件，向导那边按"检查失败"展示 */
  async function inspectGameDir(target: string): Promise<GameDirInspection> {
    return window.electronAPI.config.inspectDir(target)
  }

  /** 保存目录；成功后顺手刷新应用信息，页面无需重启 */
  async function saveGameDir(input: { root: string; label?: string }): Promise<SaveGameDirResult> {
    const result = await window.electronAPI.config.saveGameDir(input)
    if (result.ok) {
      config.value = result.summary
      await loadAppInfo()
    }
    return result
  }

  /** 改一个已有目录（换路径或改名） */
  async function updateGameDir(input: {
    id: string
    root?: string
    label?: string
  }): Promise<SaveGameDirResult> {
    const result = await window.electronAPI.config.updateGameDir(input)
    if (result.ok) {
      config.value = result.summary
      await loadAppInfo()
    }
    return result
  }

  /** 删一个目录；删光了采集状态会回到"未配置" */
  async function removeGameDir(id: string): Promise<SaveGameDirResult> {
    const result = await window.electronAPI.config.removeGameDir(id)
    if (result.ok) {
      config.value = result.summary
      await loadAppInfo()
    }
    return result
  }

  function cancelWizard(): void {
    wizardCancelled.value = true
  }

  return {
    sidebarCollapsed,
    appInfo,
    config,
    wizardCancelled,
    collectorState,
    configured,
    toggleSidebar,
    loadAppInfo,
    loadConfig,
    pickGameDir,
    inspectGameDir,
    saveGameDir,
    updateGameDir,
    removeGameDir,
    cancelWizard
  }
})
