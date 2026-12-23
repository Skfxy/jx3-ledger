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
    // 悬浮球是独立小窗，走同一个 index.html，只换路由
    path: '/float-ball',
    name: 'float-ball',
    component: () => import('@renderer/views/FloatBallView.vue'),
    meta: { title: '悬浮球', hidden: true }
  },
  {
    // 自动记账成功的置顶文字提示条（独立透明小窗）
    path: '/notify-toast',
    name: 'notify-toast',
    component: () => import('@renderer/views/NotifyToastView.vue'),
    meta: { title: '记账成功', hidden: true }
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
 * - 已配过目录也可以再进向导（设置页的"添加目录"要能走过去），
 *   但不能把用户"弹"进去——只有未配置时才是强制
 * 配置摘要在 store 里缓存一次，后续导航不再走 IPC。
 */
router.beforeEach(async (to) => {
  const appStore = useAppStore()
  if (!appStore.config) await appStore.loadConfig()

  // 悬浮球与提示条是独立小窗，不能套用主窗口的首次启动拦截；
  // 否则未配置游戏目录时会被重定向到向导页，小窗里只剩被裁切的界面。
  if (to.name === 'float-ball' || to.name === 'notify-toast') return true

  if (!appStore.configured && to.name !== 'setup' && !appStore.wizardCancelled) {
    return { name: 'setup' }
  }
  return true
})

export default router
