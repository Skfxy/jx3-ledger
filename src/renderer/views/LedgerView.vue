<script setup lang="ts">
import PageShell from '@renderer/components/PageShell.vue'
import { useAppStore } from '@renderer/stores/app'

const appStore = useAppStore()
</script>

<template>
  <PageShell
    title="账本"
    description="每场副本一条记录：角色、心法、副本、收入、花费、净额、日期。支持筛选、手动修正与手动追加。"
    requirement="FR-03-2 / FR-03-3 / FR-03-4 / FR-04"
  >
    <el-empty
      :description="
        appStore.configured ? '还没有账本记录，打一场副本就会自动出现' : '未配置游戏目录，暂时不会记录任何场次'
      "
      :image-size="96"
    />
  </PageShell>
</template>
