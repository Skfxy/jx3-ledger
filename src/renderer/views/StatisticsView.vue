<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { StatBucket, StatisticsData } from '@shared/types'
import PageShell from '@renderer/components/PageShell.vue'

/**
 * 统计页。
 *
 * 口径和账本列表共用一条 WHERE（`include_in_stats = 1 AND status != 'excluded'`），
 * 所以这里不写任何过滤逻辑——数字对不上时，问题一定在「这一场算不算」，不在公式。
 *
 * 画的是横向条而不是折线：数据量小（几十场、几个副本），条状比图更省事也更好读，
 * 还省掉一个图表库的体积。
 */

const data = ref<StatisticsData | null>(null)
const loading = ref(false)

const overview = computed(
  () =>
    data.value?.overview ?? {
      raidCount: 0,
      incomeTotal: 0,
      expenseTotal: 0,
      netTotal: 0,
      avgNet: 0,
      firstAt: null,
      lastAt: null
    }
)

const hasData = computed(() => overview.value.raidCount > 0)

const maxDungeon = computed(() => maxAbs(data.value?.byDungeon ?? []))
const maxCharacter = computed(() => maxAbs(data.value?.byCharacter ?? []))
const maxMonth = computed(() => maxAbs(data.value?.byMonth ?? []))

function maxAbs(buckets: StatBucket[]): number {
  return buckets.reduce((max, item) => Math.max(max, Math.abs(item.netTotal)), 0)
}

function money(value: number): string {
  return Math.round(value).toLocaleString('zh-CN')
}

/** 条宽按绝对值算，负数靠颜色区分，不靠方向——横条反向读起来更费劲 */
function barWidth(value: number, max: number): string {
  if (max <= 0) return '0%'
  return `${Math.max(2, Math.round((Math.abs(value) / max) * 100))}%`
}

function rangeText(): string {
  const { firstAt, lastAt } = overview.value
  if (!firstAt || !lastAt) return ''
  return `${firstAt.slice(0, 10)} 至 ${lastAt.slice(0, 10)}`
}

async function load(): Promise<void> {
  loading.value = true
  try {
    data.value = await window.electronAPI.stats.overview()
  } catch (error) {
    console.error('[statistics] 读取失败', error)
    ElMessage.error('读取统计失败，详情见日志')
  } finally {
    loading.value = false
  }
}

let unsubscribe: (() => void) | null = null

onMounted(() => {
  void load()
  unsubscribe = window.electronAPI.ledger.onChanged(() => void load())
})

onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<template>
  <PageShell
    title="统计"
    description="只统计计入统计的场次：5 人本、手动标成「不计入」的都不会进来。"
    requirement="FR-05"
  >
    <div v-loading="loading" class="wrap">
      <div class="stat-row">
        <div class="stat-card">
          <span class="label">场次</span>
          <strong>{{ overview.raidCount }}</strong>
          <span class="hint">{{ rangeText() }}</span>
        </div>
        <div class="stat-card">
          <span class="label">总收入</span>
          <strong>{{ money(overview.incomeTotal) }}</strong>
        </div>
        <div class="stat-card">
          <span class="label">总支出</span>
          <strong>{{ money(overview.expenseTotal) }}</strong>
        </div>
        <div class="stat-card">
          <span class="label">净收益</span>
          <strong :class="overview.netTotal >= 0 ? 'gain' : 'loss'">
            {{ money(overview.netTotal) }}
          </strong>
          <span class="hint">平均每场 {{ money(overview.avgNet) }}</span>
        </div>
      </div>

      <el-empty
        v-if="!hasData && !loading"
        description="还没有可统计的账。导入账本后，这里会按副本、角色和月份分开算。"
        :image-size="96"
      />

      <div v-else class="columns">
        <section class="panel">
          <h3>按副本</h3>
          <ul class="bars">
            <li v-for="item in data?.byDungeon ?? []" :key="item.label">
              <div class="bar-head">
                <span class="bar-label" :title="item.label">{{ item.label }}</span>
                <span class="bar-value" :class="item.netTotal >= 0 ? 'gain' : 'loss'">
                  {{ money(item.netTotal) }}
                </span>
              </div>
              <div class="bar-track">
                <div
                  class="bar-fill"
                  :class="item.netTotal >= 0 ? 'gain-bg' : 'loss-bg'"
                  :style="{ width: barWidth(item.netTotal, maxDungeon) }"
                />
              </div>
              <div class="bar-meta">
                {{ item.raidCount }} 场 · 收 {{ money(item.incomeTotal) }} · 支
                {{ money(item.expenseTotal) }}
              </div>
            </li>
          </ul>
        </section>

        <section class="panel">
          <h3>按角色</h3>
          <ul class="bars">
            <li v-for="item in data?.byCharacter ?? []" :key="item.label">
              <div class="bar-head">
                <span class="bar-label" :title="item.label">{{ item.label }}</span>
                <span class="bar-value" :class="item.netTotal >= 0 ? 'gain' : 'loss'">
                  {{ money(item.netTotal) }}
                </span>
              </div>
              <div class="bar-track">
                <div
                  class="bar-fill"
                  :class="item.netTotal >= 0 ? 'gain-bg' : 'loss-bg'"
                  :style="{ width: barWidth(item.netTotal, maxCharacter) }"
                />
              </div>
              <div class="bar-meta">
                {{ item.raidCount }} 场 · 收 {{ money(item.incomeTotal) }} · 支
                {{ money(item.expenseTotal) }}
              </div>
            </li>
          </ul>
        </section>
      </div>

      <section v-if="hasData" class="panel month-panel">
        <h3>按月</h3>
        <ul class="bars month-bars">
          <li v-for="item in data?.byMonth ?? []" :key="item.label">
            <div class="bar-head">
              <span class="bar-label">{{ item.label }}</span>
              <span class="bar-value" :class="item.netTotal >= 0 ? 'gain' : 'loss'">
                {{ money(item.netTotal) }}
              </span>
            </div>
            <div class="bar-track">
              <div
                class="bar-fill"
                :class="item.netTotal >= 0 ? 'gain-bg' : 'loss-bg'"
                :style="{ width: barWidth(item.netTotal, maxMonth) }"
              />
            </div>
            <div class="bar-meta">{{ item.raidCount }} 场</div>
          </li>
        </ul>
      </section>
    </div>
  </PageShell>
</template>

<style scoped>
.wrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.stat-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.stat-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 16px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-lighter);
}

.stat-card .label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.stat-card strong {
  font-size: 22px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.stat-card .hint {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.panel {
  padding: 16px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}

.panel h3 {
  margin: 0 0 12px;
  font-size: 14px;
  font-weight: 600;
}

.bars {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bar-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.bar-label {
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar-value {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.bar-track {
  margin: 4px 0;
  height: 6px;
  border-radius: 3px;
  background: var(--el-fill-color);
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: 3px;
  transition: width 0.2s ease;
}

.gain-bg {
  background: var(--el-color-success);
}

.loss-bg {
  background: var(--el-color-danger);
}

.bar-meta {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.month-bars {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px 24px;
}

.gain {
  color: var(--el-color-success);
}

.loss {
  color: var(--el-color-danger);
}
</style>
