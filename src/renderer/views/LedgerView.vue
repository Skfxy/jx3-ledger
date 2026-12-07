<script setup lang="ts">
import { computed } from 'vue'
import PageShell from '@renderer/components/PageShell.vue'
import { useAppStore } from '@renderer/stores/app'

const appStore = useAppStore()

/** 空态文案要能区分"没配目录""目录失效""配好了但还没打过本" */
const emptyText = computed(() => {
  if (!appStore.configured) return '未配置游戏目录，暂时不会记录任何场次'
  if (appStore.config?.missing) return '游戏目录已失效，重选目录后才会继续记账（历史记录不受影响）'
  return '还没有账本记录，打一场副本就会自动出现'
})
</script>

<template>
  <PageShell
    title="账本"
    description="每场副本一条记录：角色、心法、副本、收入、花费、净额、日期。支持筛选、手动修正与手动追加。"
    requirement="FR-03-2 / FR-03-3 / FR-03-4 / FR-04"
  >
    <el-empty :description="emptyText" :image-size="96" />
  </PageShell>
</template>
