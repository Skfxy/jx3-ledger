import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  AppInfo,
  CollectorState,
  ConfigSummary,
  CurrentRoleInfo,
  EnvReportResult,
  GameDirInspection,
  LaunchSettings,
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

  /** 当前登录角色；null 表示游戏没开或没检测到在线角色 */
  const currentRole = ref<CurrentRoleInfo | null>(null)

  async function loadCurrentRole(): Promise<void> {
    try {
      currentRole.value = await window.electronAPI.presence.current()
    } catch (error) {
      console.error('[presence] 读取当前角色失败:', error)
    }
  }

  function setCurrentRole(role: CurrentRoleInfo | null): void {
    currentRole.value = role
  }

  /** 拉一次配置摘要。失败不抛给组件，按未配置处理——界面宁可保守也不能白屏 */
  async function loadConfig(): Promise<void> {
    try {
      config.value = await window.electronAPI.config.get()
    } catch (error) {
      console.error('[config] 读取配置摘要失败:', error)
      config.value = {
        configured: false,
        gameDir: null,
        collectorState: 'unconfigured',
        missing: false
      }
    }
  }

  async function pickGameDir(): Promise<string | null> {
    return window.electronAPI.config.pickDirectory()
  }

  /** 检查目录（定位 MY#DATA + 四项校验）。失败不抛给组件，向导那边按"检查失败"展示 */
  async function inspectGameDir(target: string): Promise<GameDirInspection> {
    return window.electronAPI.config.inspectDir(target)
  }

  /** 保存目录（单目录，已存在即覆盖）；成功后顺手刷新应用信息，页面无需重启 */
  async function saveGameDir(input: { root: string; label?: string }): Promise<SaveGameDirResult> {
    const result = await window.electronAPI.config.saveGameDir(input)
    if (result.ok) {
      config.value = result.summary
      await loadAppInfo()
    }
    return result
  }

  /** 清除目录配置；采集状态回到"未配置"，历史账本不动 */
  async function clearGameDir(): Promise<SaveGameDirResult> {
    const result = await window.electronAPI.config.clearGameDir()
    if (result.ok) {
      config.value = result.summary
      await loadAppInfo()
    }
    return result
  }

  function cancelWizard(): void {
    wizardCancelled.value = true
  }

  /** 生成环境检测报告。失败原因原样带回给页面，不在这里吞掉 */
  async function generateEnvReport(): Promise<EnvReportResult> {
    return window.electronAPI.report.generate()
  }

  /** 开机自启状态：null 表示还没读；读失败按"不可用"处理，不让开关显示成开启 */
  const launchSettings = ref<LaunchSettings | null>(null)

  async function loadLaunchSettings(): Promise<void> {
    try {
      launchSettings.value = await window.electronAPI.app.getLaunchSettings()
    } catch (error) {
      console.error('[autostart] 读取开机自启状态失败:', error)
      launchSettings.value = { supported: false, openAtLogin: false, reason: '读取失败' }
    }
  }

  /** 切换自启。返回值就是系统的真实状态，界面直接用它回填开关 */
  async function setLaunchAtLogin(enabled: boolean): Promise<LaunchSettings> {
    const result = await window.electronAPI.app.setLaunchAtLogin(enabled)
    launchSettings.value = result
    return result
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
    clearGameDir,
    cancelWizard,
    generateEnvReport,
    launchSettings,
    loadLaunchSettings,
    setLaunchAtLogin,
    currentRole,
    loadCurrentRole,
    setCurrentRole
  }
})
