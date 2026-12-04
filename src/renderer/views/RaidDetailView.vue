<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import PageShell from '@renderer/components/PageShell.vue'

const route = useRoute()
const raidId = computed(() => route.params.id)
</script>

<template>
  <PageShell
    title="场次详情"
    :description="`按 BOSS 分组的掉落、买家与成交价，以及本角色的收支明细。当前场次 ID：${raidId}`"
    requirement="FR-03-1 / FR-03-3"
  />
</template>
