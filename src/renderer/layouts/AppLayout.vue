<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '@renderer/stores/app'
import { SIDEBAR_WIDTH } from '@shared/constants'

const route = useRoute()
const router = useRouter()
const appStore = useAppStore()

/** 参与左侧导航的路由：meta.hidden 的不显示 */
const navItems = computed(() =>
  router
    .getRoutes()
    .filter((r) => !r.meta.hidden && typeof r.meta.title === 'string' && r.path !== '/')
    .map((r) => ({
      path: r.path,
      title: r.meta.title as string,
      icon: (r.meta.icon as string | undefined) ?? 'Menu'
    }))
)

const activeMenu = computed(() => route.path)

const pageTitle = computed(() => (route.meta.title as string | undefined) ?? '')

const collectorLabel = computed(() => {
  switch (appStore.collectorState) {
    case 'unconfigured':
      return '未配置游戏目录'
    case 'watching':
      return '监听中'
    case 'raid_active':
      return '副本进行中'
    default:
      return '待机'
  }
})
</script>

<template>
  <el-container class="layout">
    <el-aside :width="appStore.sidebarCollapsed ? '64px' : `${SIDEBAR_WIDTH}px`" class="aside">
      <div class="brand">
        <span class="brand-mark">账</span>
        <span v-show="!appStore.sidebarCollapsed" class="brand-text">副本账本</span>
      </div>

      <el-menu
        :default-active="activeMenu"
        :collapse="appStore.sidebarCollapsed"
        :collapse-transition="false"
        router
        class="menu"
      >
        <el-menu-item v-for="item in navItems" :key="item.path" :index="item.path">
          <el-icon><component :is="item.icon" /></el-icon>
          <template #title>{{ item.title }}</template>
        </el-menu-item>
      </el-menu>

      <div class="aside-footer">
        <el-tag v-if="!appStore.sidebarCollapsed" size="small" type="info" effect="plain">
          {{ collectorLabel }}
        </el-tag>
      </div>
    </el-aside>

    <el-container>
      <el-header class="header">
        <div class="header-left">
          <el-button text :icon="appStore.sidebarCollapsed ? 'Expand' : 'Fold'" @click="appStore.toggleSidebar" />
          <span class="page-title">{{ pageTitle }}</span>
        </div>
        <div class="header-right">
          <span class="version">v{{ appStore.appInfo?.version ?? '0.1.0' }}</span>
        </div>
      </el-header>

      <el-main class="main">
        <router-view v-slot="{ Component }">
          <transition name="page-fade" mode="out-in">
            <component :is="Component" />
          </transition>
        </router-view>
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped>
.layout {
  height: 100%;
}

.aside {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--el-border-color-light);
  background: var(--el-bg-color);
  transition: width 0.18s ease;
  overflow: hidden;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 56px;
  padding: 0 18px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  flex-shrink: 0;
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  background: var(--el-color-primary);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  flex-shrink: 0;
}

.brand-text {
  font-size: 15px;
  font-weight: 600;
  white-space: nowrap;
}

.menu {
  border-right: none;
  flex: 1;
  overflow-y: auto;
}

.aside-footer {
  padding: 12px 18px;
  border-top: 1px solid var(--el-border-color-lighter);
  flex-shrink: 0;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 56px;
  padding: 0 16px;
  border-bottom: 1px solid var(--el-border-color-light);
  background: var(--el-bg-color);
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.page-title {
  font-size: 15px;
  font-weight: 600;
}

.version {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.main {
  padding: 16px;
  overflow-y: auto;
  background: var(--el-bg-color-page);
}
</style>
