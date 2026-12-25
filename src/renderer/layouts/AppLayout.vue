<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '@renderer/stores/app'
import { SIDEBAR_WIDTH } from '@shared/constants'
import appIcon from '@renderer/assets/app-icon.png'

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
        <img class="brand-mark" :src="appIcon" alt="" draggable="false" />
        <div v-show="!appStore.sidebarCollapsed" class="brand-texts">
          <span class="brand-text">话游</span>
          <span class="brand-sub">剑三本地账册</span>
        </div>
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
            <span v-else class="role-school">当前没有检测到登录角色</span>
          </div>
        </div>
        <div v-show="!appStore.sidebarCollapsed" class="status-line">
          <span><i class="status-dot" :class="{ online: !!appStore.currentRole }" />{{ collectorLabel }}</span>
          <span class="version">v{{ appStore.appInfo?.version ?? '0.1.0' }}</span>
        </div>
      </div>
    </el-aside>

    <el-container class="body">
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
        </div>
      </el-header>

      <el-main class="main">
        <div v-if="!appStore.configured && route.name !== 'setup'" class="banner">
          <el-icon class="banner-icon"><Warning /></el-icon>
          <span class="banner-text">还没配置游戏目录，自动记账没有启动。历史账本仍可查看。</span>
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
  background:
    radial-gradient(1100px 440px at 8% -12%, rgba(124, 140, 255, 0.15), transparent 62%),
    radial-gradient(820px 360px at 96% -4%, rgba(60, 170, 255, 0.13), transparent 62%),
    var(--app-bg);
}

.body {
  min-width: 0;
  background: transparent;
}

/* ===== 侧栏：浅蓝紫渐变 + 胶囊导航 ===== */
.aside {
  display: flex;
  flex-direction: column;
  border-right: 1px solid rgba(255, 255, 255, 0.9);
  background: linear-gradient(180deg, #edf2ff 0%, #f5f3ff 48%, #eef5ff 100%);
  box-shadow: 8px 0 24px rgba(92, 108, 180, 0.05);
  /* 折叠是每天十几次的动作，够快就行，别做成"表演" */
  transition: width 120ms var(--ease-out);
  overflow: hidden;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 64px;
  padding: 0 12px;
  flex-shrink: 0;
}

.brand-mark {
  display: block;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  object-fit: contain;
  /* 图标自带透明圆角，投影跟随图形轮廓 */
  filter: drop-shadow(0 5px 10px rgba(60, 76, 140, 0.28));
}

.brand-texts {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.25;
}

.brand-text {
  font-size: 14px;
  font-weight: 800;
  white-space: nowrap;
  color: var(--app-text);
}

.brand-sub {
  margin-top: 2px;
  font-size: 10px;
  color: #8790a6;
  white-space: nowrap;
}

.menu {
  border-right: none;
  background: transparent;
  padding: 4px 8px;
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
}

.menu:not(.is-collapsed) :deep(.el-menu-item) {
  position: relative;
  display: flex;
  align-items: center;
  height: 42px;
  line-height: 42px;
  margin: 0 0 8px;
  padding: 0 8px !important;
  border: 1px solid rgba(224, 230, 246, 0.9);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.72);
  color: #5d6679;
  font-size: 13.5px;
  font-weight: 600;
  transition:
    transform 0.16s ease,
    box-shadow 0.16s ease,
    background-color 0.16s ease,
    color 0.16s ease;
}

.menu:not(.is-collapsed) :deep(.el-menu-item:hover) {
  background: #fff;
  color: var(--app-text);
  transform: translateY(-1px);
  box-shadow: 0 6px 14px rgba(84, 102, 170, 0.08);
}

.menu:not(.is-collapsed) :deep(.el-menu-item.is-active) {
  background: var(--app-grad);
  color: #fff;
  border-color: transparent;
  font-weight: 700;
  box-shadow: 0 8px 18px rgba(80, 105, 255, 0.3);
}

.menu :deep(.el-menu-item .el-icon) {
  width: 28px;
  height: 28px;
  margin-right: 8px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #e9efff;
  color: #5165e8;
  font-size: 15px;
  flex: none;
  transition:
    background-color 0.16s ease,
    color 0.16s ease;
}

.menu :deep(.el-menu-item.is-active .el-icon) {
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
}

/* 折叠态：保持 64px 宽度下居中、可点，不套展开态的胶囊白底 */
.menu.is-collapsed {
  padding: 4px 0;
}

.menu.is-collapsed :deep(.el-menu-item) {
  height: 44px;
  line-height: 44px;
  margin: 0 8px 8px;
  padding: 0 !important;
  border-radius: 12px;
  justify-content: center;
}

.menu.is-collapsed :deep(.el-menu-item .el-icon) {
  margin-right: 0;
  background: transparent;
}

.menu.is-collapsed :deep(.el-menu-item.is-active) {
  background: var(--app-grad);
  color: #fff;
  box-shadow: 0 6px 14px rgba(80, 105, 255, 0.28);
}

.menu.is-collapsed :deep(.el-menu-item.is-active .el-icon) {
  background: transparent;
  color: #fff;
}

.aside-footer {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
  padding: 12px 10px 14px;
  border-top: 1px solid rgba(227, 233, 246, 0.8);
  flex-shrink: 0;
}

.role-line {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 10px 8px;
  border-radius: 16px;
  border: 1px solid #e3e8f5;
  background: rgba(255, 255, 255, 0.84);
  box-shadow: 0 6px 16px rgba(85, 100, 160, 0.06);
}

.role-line.is-collapsed {
  justify-content: center;
  padding: 10px 0;
  background: rgba(255, 255, 255, 0.6);
  border-color: transparent;
  box-shadow: none;
}

.role-texts {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.role-name {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--app-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-school {
  font-size: 10.5px;
  color: #8a93a7;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--el-text-color-placeholder);
  flex-shrink: 0;
}

.role-dot.online {
  background: #18b26b;
  box-shadow: 0 0 0 3px rgba(24, 178, 107, 0.14);
}

.status-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
  padding: 0 2px;
  font-size: 10.5px;
  color: #79839a;
}

.status-line > span:first-child {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-line .version {
  flex: none;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #aab3c5;
  display: inline-block;
}

.status-dot.online {
  background: #18b26b;
  box-shadow: 0 0 0 2px rgba(24, 178, 107, 0.14);
}

/* ===== 顶栏：融入页面底色，只保留轻量的信息和操作 ===== */
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 52px;
  padding: 0 20px 0 12px;
  border-bottom: none;
  background: transparent;
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.page-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--app-text);
}

.header-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.role-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 320px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid #e3e8f5;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.86);
  font-size: 12px;
  font-weight: 500;
  color: #5f6980;
}

.role-chip.online {
  border-color: #e3e8f5;
  background: rgba(255, 255, 255, 0.86);
  color: var(--app-text);
  font-weight: 600;
}

.role-chip-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-chip-school {
  padding-left: 6px;
  border-left: 1px solid #e8ebf5;
  color: var(--app-text-2);
  font-weight: 500;
  white-space: nowrap;
}

.version {
  font-size: 11.5px;
  color: var(--app-muted);
}

.main {
  padding: 4px 24px 24px;
  overflow-y: auto;
  background: transparent;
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
  border-radius: 12px;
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