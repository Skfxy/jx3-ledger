<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { formatAutoRecordedMessage } from '@shared/auto-record'
import { useAppStore } from '@renderer/stores/app'
import { playAutoRecordedSound } from '@renderer/utils/notify-sound'
import AppLayout from '@renderer/layouts/AppLayout.vue'

const appStore = useAppStore()
const router = useRouter()

/** 悬浮球是独立小窗：不要侧边栏、不要标题栏，只留那颗球 */
const isFloatBall = computed(() => router.currentRoute.value.name === 'float-ball')
/** 记账成功提示条也是独立小窗，不加载主界面数据 */
const isNotifyToast = computed(() => router.currentRoute.value.name === 'notify-toast')
const isStandaloneWindow = computed(() => isFloatBall.value || isNotifyToast.value)

let unsubscribeNav: (() => void) | null = null
let unsubscribePresence: (() => void) | null = null
let unsubscribeAutoRecorded: (() => void) | null = null
let unsubscribeNotifySound: (() => void) | null = null

onMounted(() => {
  if (isNotifyToast.value) return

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

  // 自动记账成功提示：仅主窗口显示（悬浮球小窗不弹大 toast）
  if (!isFloatBall.value) {
    unsubscribeNotifySound = window.electronAPI.ledger.onPlayNotifySound(() => {
      playAutoRecordedSound()
    })
    unsubscribeAutoRecorded = window.electronAPI.ledger.onAutoRecorded((payload) => {
      ElMessage.success({ message: formatAutoRecordedMessage(payload), duration: 4500 })
    })
  }
})

onUnmounted(() => {
  unsubscribeNav?.()
  unsubscribeNav = null
  unsubscribePresence?.()
  unsubscribePresence = null
  unsubscribeAutoRecorded?.()
  unsubscribeAutoRecorded = null
  unsubscribeNotifySound?.()
  unsubscribeNotifySound = null
})
</script>

<template>
  <router-view v-if="isStandaloneWindow" />
  <AppLayout v-else />
</template>

