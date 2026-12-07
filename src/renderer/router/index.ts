import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { useAppStore } from '@renderer/stores/app'

/**
 * 路由表。
 * Electron 生产环境走 file:// 协议，必须用 hash 模式，否则刷新会 404。
 */
const routes: RouteRecordRaw[] = [
  {
    path: '/',
    redirect: '/ledger'
  },
  {
    path: '/ledger',
    name: 'ledger',
    component: () => import('@renderer/views/LedgerView.vue'),
    meta: { title: '账本', icon: 'Notebook' }
  },
  {
    path: '/raid/:id',
    name: 'raid-detail',
    component: () => import('@renderer/views/RaidDetailView.vue'),
    meta: { title: '场次详情', hidden: true }
  },
  {
    path: '/characters',
    name: 'characters',
    component: () => import('@renderer/views/CharactersView.vue'),
    meta: { title: '角色', icon: 'User' }
  },
  {
    path: '/statistics',
    name: 'statistics',
    component: () => import('@renderer/views/StatisticsView.vue'),
    meta: { title: '统计', icon: 'TrendCharts' }
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('@renderer/views/SettingsView.vue'),
    meta: { title: '设置', icon: 'Setting' }
  },
  {
    path: '/setup',
    name: 'setup',
    component: () => import('@renderer/views/SetupWizardView.vue'),
    meta: { title: '游戏目录配置', hidden: true }
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/ledger'
  }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

/**
 * 首次启动拦截（FR-00）：
 * - 没配过目录 → 一律先落向导；用户在本会话里点过"暂不配置"才放行进主界面
 * - 已配过目录还想进向导 → 回账本，避免用户配完再被领回空向导
 * 配置摘要在 store 里缓存一次，后续导航不再走 IPC。
 */
router.beforeEach(async (to) => {
  const appStore = useAppStore()
  if (!appStore.config) await appStore.loadConfig()

  if (!appStore.configured && to.name !== 'setup' && !appStore.wizardCancelled) {
    return { name: 'setup' }
  }
  if (appStore.configured && to.name === 'setup') {
    return { name: 'ledger' }
  }
  return true
})

export default router
