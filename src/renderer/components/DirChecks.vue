<script setup lang="ts">
import type { GameDirCheck } from '@shared/types'

/** 五项校验结论的统一样式：向导与设置页共用，避免两处文案/配色跑偏 */
defineProps<{ checks: GameDirCheck[] }>()
</script>

<template>
  <ul class="checks">
    <li
      v-for="check in checks"
      :key="check.id"
      :class="['check', check.passed ? 'ok' : check.level === 'hard' ? 'bad' : 'warn']"
    >
      <el-icon class="check-icon">
        <component :is="check.passed ? 'CircleCheck' : 'Warning'" />
      </el-icon>
      <span class="check-label">{{ check.label }}</span>
      <span v-if="!check.passed" class="check-msg">{{ check.message }}</span>
    </li>
  </ul>
</template>

<style scoped>
.checks {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.check {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
  line-height: 1.6;
}

.check-icon {
  flex-shrink: 0;
  transform: translateY(2px);
}

.check-label {
  color: var(--el-text-color-regular);
}

.check-msg {
  color: var(--el-text-color-secondary);
}

.check.ok .check-icon {
  color: var(--el-color-success);
}

.check.warn .check-icon {
  color: var(--el-color-warning);
}

.check.bad .check-icon {
  color: var(--el-color-danger);
}
</style>
