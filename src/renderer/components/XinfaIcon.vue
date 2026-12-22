<script setup lang="ts">
import { computed } from 'vue'
import { xinfaVisual } from '@renderer/utils/xinfa-icons'

/**
 * 心法小图标：优先用本地心法 PNG，未收录时退回门派色首字。
 * 供心法下拉选项和已选值前缀共用，保证两处图标同尺寸、同圆角。
 */
const props = defineProps<{ name?: string }>()

const visual = computed(() => xinfaVisual(props.name))
</script>

<template>
  <img
    v-if="visual.url"
    class="xinfa-icon"
    :src="visual.url"
    :alt="name || ''"
    :title="name || ''"
  />
  <span
    v-else
    class="xinfa-fallback"
    :style="{ backgroundColor: visual.color }"
    :title="name || ''"
  >
    {{ visual.short }}
  </span>
</template>

<style scoped>
.xinfa-icon,
.xinfa-fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  vertical-align: middle;
}

.xinfa-icon {
  object-fit: cover;
  box-shadow: 0 0 0 1px rgba(110, 125, 170, 0.12);
}

.xinfa-fallback {
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
</style>