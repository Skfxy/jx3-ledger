<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '@renderer/stores/app'
import AppLayout from '@renderer/layouts/AppLayout.vue'

const appStore = useAppStore()
const router = useRouter()

let unsubscribeNav: (() => void) | null = null

onMounted(() => {
  // 启动即拉一次运行环境信息，供关于页与诊断使用
  void appStore.loadAppInfo()

  // 托盘菜单点「打开账本」「设置」时，主进程把目标路由推过来
  unsubscribeNav = window.electronAPI.nav.onGo((path) => {
    void router.push(path)
  })
})

onUnmounted(() => {
  unsubscribeNav?.()
  unsubscribeNav = null
})
</script>

<template>
  <AppLayout />
</template>
