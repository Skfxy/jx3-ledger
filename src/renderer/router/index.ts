import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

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

export default router
