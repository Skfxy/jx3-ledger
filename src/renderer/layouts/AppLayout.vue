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

const roleLabel = computed(() => {
  const role = appStore.currentRole
  if (!role) return '未检测到在线角色'
  return `${role.name} · ${role.server}`
})

const roleTitle = computed(() => {
  const role = appStore.currentRole
  if (!role) return '当前没有检测到登录角色'
  const parts = [`当前角色：${role.name} · ${role.server}`]
  if (role.school) parts.push(role.school)
  if (role.inDungeon) parts.push('副本中')
  return parts.join(' · ')
})

/** 顶部横幅上的"去配置"：任何时候都能回到向导 */
function goSetup(): void {
  void router.push({ name: 'setup' })
}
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
        :class="{ 'is-collapsed': appStore.sidebarCollapsed }"
        router
        class="menu"
      >
        <el-menu-item v-for="item in navItems" :key="item.path" :index="item.path">
          <el-icon><component :is="item.icon" /></el-icon>
          <template #title>{{ item.title }}</template>
        </el-menu-item>
      </el-menu>

      <div class="aside-footer">
        <div
          class="role-line"
          :class="{ 'is-collapsed': appStore.sidebarCollapsed }"
          :title="roleTitle"
        >
          <span class="role-dot" :class="{ online: !!appStore.currentRole }" />
          <div v-show="!appStore.sidebarCollapsed" class="role-texts">
            <span class="role-name">{{ roleLabel }}</span>
            <span v-if="appStore.currentRole?.school" class="role-school">
              {{ appStore.currentRole.school }}{{ appStore.currentRole.inDungeon ? ' · 副本中' : '' }}
            </span>
          </div>
        </div>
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
          <div class="role-chip" :class="{ online: !!appStore.currentRole }" :title="roleTitle">
            <span class="role-dot" :class="{ online: !!appStore.currentRole }" />
            <span class="role-chip-name">{{ roleLabel }}</span>
            <span v-if="appStore.currentRole?.school" class="role-chip-school">
              {{ appStore.currentRole.school }}
            </span>
          </div>
          <span class="version">v{{ appStore.appInfo?.version ?? '0.1.0' }}</span>
        </div>
      </el-header>

      <el-main class="main">
        <div v-if="!appStore.configured && route.name !== 'setup'" class="banner">
          <el-icon class="banner-icon"><Warning /></el-icon>
          <span class="banner-text">未配置游戏目录，采集层没有启动，账本不会自动记账。</span>
          <el-button link type="primary" @click="goSetup">去配置</el-button>
        </div>

        <div v-else-if="appStore.config?.missing" class="banner banner-danger">
          <el-icon class="banner-icon"><Warning /></el-icon>
          <span class="banner-text">
            游戏目录已失效（可能被改名、重装或移动硬盘没插）。历史账本照常可看，重新选一下目录就能继续记账。
          </span>
          <el-button link type="danger" @click="goSetup">重选目录</el-button>
        </div>

        <router-view v-slot="{ Component }">
          <component :is="Component" />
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
  /* 折叠是每天十几次的动作，够快就行，别做成"表演" */
  transition: width 120ms var(--ease-out);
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

/* 展开态才做圆角胶囊，折叠态保持 EP 原始布局，免得 64px 宽度里挤成一团 */
.menu:not(.is-collapsed) :deep(.el-menu-item) {
  position: relative;
  height: 40px;
  margin: 2px 8px;
  border-radius: 6px;
  transition:
    background-color var(--dur-fast) ease,
    color var(--dur-fast) ease;
}

.menu:not(.is-collapsed) :deep(.el-menu-item:hover) {
  background: var(--el-fill-color-light);
}

.menu:not(.is-collapsed) :deep(.el-menu-item.is-active) {
  background: var(--el-color-primary-light-9);
  font-weight: 600;
}

/* 当前页指示条：从中间长出来，比整块高亮更安静 */
.menu:not(.is-collapsed) :deep(.el-menu-item.is-active)::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  width: 3px;
  height: 16px;
  margin-top: -8px;
  border-radius: 0 2px 2px 0;
  background: var(--el-color-primary);
  transform: scaleY(1);
  transition: transform var(--dur-base) var(--ease-out);
}

.aside-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--el-border-color-lighter);
  flex-shrink: 0;
}

.role-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.role-line.is-collapsed {
  justify-content: center;
}

.role-texts {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.role-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-school {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.role-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--el-text-color-placeholder);
  flex-shrink: 0;
}

.role-dot.online {
  background: var(--el-color-success);
  box-shadow: 0 0 0 2px var(--el-color-success-light-8);
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.role-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 320px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 13px;
  background: var(--el-fill-color-lighter);
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.role-chip.online {
  border-color: var(--el-color-success-light-5);
  background: var(--el-color-success-light-9);
  color: var(--el-text-color-primary);
}

.role-chip-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-chip-school {
  padding-left: 6px;
  border-left: 1px solid var(--el-border-color-lighter);
  color: var(--el-text-color-secondary);
  white-space: nowrap;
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
  /*
   * 列向 flex：子页面（PageShell）能拿到确定高度，表格才有东西可"收缩"。
   * 不加这条时 .page 的 height:100% 失效，页面按内容自然撑开，
   * 分页器这类贴在底部的东西会被挤出可视区。
   */
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.banner {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid var(--el-color-warning-light-5);
  border-radius: 6px;
  background: var(--el-color-warning-light-9);
  /* 横幅是"突然出现"的，给它一个短促的下落，避免生硬地顶开内容 */
  opacity: 1;
  transform: translateY(0);
  transition:
    opacity var(--dur-base) var(--ease-out),
    transform var(--dur-base) var(--ease-out);

  @starting-style {
    opacity: 0;
    transform: translateY(-6px);
  }
}

.banner-icon {
  color: var(--el-color-warning);
  flex-shrink: 0;
}

.banner-text {
  flex: 1;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.banner-danger {
  border-color: var(--el-color-danger-light-5);
  background: var(--el-color-danger-light-9);
}

.banner-danger .banner-icon {
  color: var(--el-color-danger);
}
</style>
