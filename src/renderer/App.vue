<script setup lang="ts">
import { onMounted } from 'vue'
import { useAppStore } from '@renderer/stores/app'
import AppLayout from '@renderer/layouts/AppLayout.vue'

const appStore = useAppStore()

// 启动即拉一次运行环境信息，供关于页与诊断使用
onMounted(() => {
  void appStore.loadAppInfo()
})
</script>

<template>
  <AppLayout />
</template>
