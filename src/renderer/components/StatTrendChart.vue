<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { buildTrendLayout, DEFAULT_PADDING, type TrendPoint } from '@renderer/utils/stat-charts'

/**
 * 月度净额折线。
 *
 * 不引图表库：整张图只有一条线、一个 0 轴、几个月到十几个点，
 * 手写 SVG 比引入 100 KB 的依赖更好读，也不用担心它偷偷联网（INV-2）。
 *
 * 几何计算全在 `@renderer/utils/stat-charts` 里（有单测钉住退化形态），
 * 这里只负责量容器宽度、把坐标贴上去。
 */
const props = withDefaults(defineProps<{ points: TrendPoint[]; height?: number }>(), {
  height: 200
})

const wrapper = ref<HTMLElement | null>(null)
const width = ref(640)
let observer: ResizeObserver | null = null

onMounted(() => {
  const element = wrapper.value
  if (!element) return
  const measure = (): void => {
    const next = element.clientWidth
    if (next > 0) width.value = next
  }
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(measure)
    observer.observe(element)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

const layout = computed(() => buildTrendLayout(props.points, width.value, props.height))

/** 点太多就只标首尾，免得 X 轴挤成一团 */
function showLabel(index: number): boolean {
  if (props.points.length <= 6) return true
  return index === 0 || index === props.points.length - 1
}

function tickText(label: string, index: number): string {
  // 首点带年份，其余只写月份：一段区间里年份通常不变，重复写只会挤
  return index === 0 ? label : `${Number(label.slice(5))} 月`
}

function compact(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 10000) {
    const wan = value / 10000
    return `${wan.toFixed(Math.abs(wan) >= 10 ? 0 : 1)} 万`
  }
  return Math.round(value).toLocaleString('zh-CN')
}
</script>

<template>
  <div ref="wrapper" class="chart">
    <svg
      :viewBox="`0 0 ${width} ${height}`"
      :width="width"
      :height="height"
      role="img"
      aria-label="月度净收益趋势"
    >
      <line
        class="grid"
        :x1="DEFAULT_PADDING.left"
        :x2="width - DEFAULT_PADDING.right"
        :y1="DEFAULT_PADDING.top"
        :y2="DEFAULT_PADDING.top"
      />
      <line
        class="grid"
        :x1="DEFAULT_PADDING.left"
        :x2="width - DEFAULT_PADDING.right"
        :y1="height - DEFAULT_PADDING.bottom"
        :y2="height - DEFAULT_PADDING.bottom"
      />
      <line
        class="zero"
        :x1="DEFAULT_PADDING.left"
        :x2="width - DEFAULT_PADDING.right"
        :y1="layout.zeroY"
        :y2="layout.zeroY"
      />

      <text
        class="axis-label"
        :x="DEFAULT_PADDING.left - 10"
        :y="DEFAULT_PADDING.top + 4"
        text-anchor="end"
      >
        {{ compact(layout.max) }}
      </text>
      <text
        class="axis-label"
        :x="DEFAULT_PADDING.left - 10"
        :y="layout.zeroY + 4"
        text-anchor="end"
      >
        0
      </text>
      <text
        v-if="layout.min < 0"
        class="axis-label"
        :x="DEFAULT_PADDING.left - 10"
        :y="height - DEFAULT_PADDING.bottom + 4"
        text-anchor="end"
      >
        {{ compact(layout.min) }}
      </text>

      <polyline class="line" :points="layout.linePoints" />

      <template v-for="(dot, index) in layout.points" :key="dot.label">
        <circle class="dot" :class="dot.value >= 0 ? 'gain' : 'loss'" :cx="dot.x" :cy="dot.y" r="3.5">
          <title>{{ dot.label }} · {{ compact(dot.value) }}</title>
        </circle>
        <text
          v-if="showLabel(index)"
          class="tick"
          :x="dot.x"
          :y="height - DEFAULT_PADDING.bottom + 20"
          text-anchor="middle"
        >
          {{ tickText(dot.label, index) }}
        </text>
      </template>
    </svg>
  </div>
</template>

<style scoped>
.chart {
  width: 100%;
  overflow: hidden;
}

svg {
  display: block;
}

.grid {
  stroke: var(--el-border-color-lighter);
  stroke-width: 1;
}

.zero {
  stroke: var(--el-text-color-placeholder);
  stroke-width: 1;
  stroke-dasharray: 4 4;
}

.line {
  fill: none;
  stroke: var(--el-color-primary);
  stroke-width: 2;
  stroke-linejoin: round;
  stroke-linecap: round;
}

.dot {
  stroke: var(--el-bg-color);
  stroke-width: 1.5;
}

.dot.gain {
  fill: var(--el-color-success);
}

.dot.loss {
  fill: var(--el-color-danger);
}

.axis-label,
.tick {
  font-size: 11px;
  fill: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}
</style>
