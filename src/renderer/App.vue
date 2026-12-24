<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '@renderer/stores/app'
import { playAutoRecordedSound } from '@renderer/utils/notify-sound'
import AppLayout from '@renderer/layouts/AppLayout.vue'

const appStore = useAppStore()
const router = useRouter()

/** 悬浮球是独立小窗：不要侧边栏、不要标题栏，只留那颗球 */
const isFloatBall = computed(() => router.currentRoute.value.name === 'float-ball')

let unsubscribeNav: (() => void) | null = null
let unsubscribePresence: (() => void) | null = null
let unsubscribeNotifySound: (() => void) | null = null

onMounted(() => {
  // 启动即拉一次运行环境信息，供关于页与诊断使用
  void appStore.loadAppInfo()
  // 当前登录角色：先拉一次，再订阅主进程推送
  void appStore.loadCurrentRole()
  unsubscribePresence = window.electronAPI.presence.onChanged((role) => {
    appStore.setCurrentRole(role)
  })

  // 托盘菜单点「打开账本」「设置」时，主进程把目标路由推过来
  unsubscribeNav = window.electronAPI.nav.onGo((path) => {
    void router.push(path)
  })

  // 自动记账提示音：仅主窗口播放（悬浮球小窗不播）
  if (!isFloatBall.value) {
    unsubscribeNotifySound = window.electronAPI.ledger.onPlayNotifySound(() => {
      playAutoRecordedSound()
    })
  }
})

onUnmounted(() => {
  unsubscribeNav?.()
  unsubscribeNav = null
  unsubscribePresence?.()
  unsubscribePresence = null
  unsubscribeNotifySound?.()
  unsubscribeNotifySound = null
})
</script>

<template>
  <router-view v-if="isFloatBall" />
  <AppLayout v-else />
</template>