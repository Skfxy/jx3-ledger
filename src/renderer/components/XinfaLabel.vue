<script setup lang="ts">
import XinfaIcon from './XinfaIcon.vue'

/** 下拉选项里的「图标 + 心法名」组合 */
defineProps<{ name: string }>()
</script>

<template>
  <span class="xinfa-label">
    <XinfaIcon :name="name" />
    <span class="xinfa-text">{{ name }}</span>
  </span>
</template>

<style scoped>
.xinfa-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  vertical-align: middle;
}

.xinfa-text {
  line-height: 1.2;
}
</style>