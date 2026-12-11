<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import type { RaidFilter, StatBucket, StatisticsData } from '@shared/types'
import { isRangeReversed } from '@shared/date-range'
import PageShell from '@renderer/components/PageShell.vue'

/**
 * 统计页。
 *
 * 口径和账本列表共用一条 WHERE（`include_in_stats = 1 AND status != 'excluded'`），
 * 区间也共用同一段时间表达式——所以这里不写任何过滤逻辑：
 * 数字对不上时，问题一定在「这一场算不算」，不在公式。
 *
 * 画的是横向条而不是折线：数据量小（几十场、几个副本），条状比图更省事也更好读，
 * 还省掉一个图表库的体积。
 */

const router = useRouter()

/** 区间预设。默认本月：这一页最常回答的是「这个月赚了多少」 */
type RangeKey = 'month' | 'lastMonth' | 'all' | 'custom'
const RANGE_LABELS: Array<{ key: RangeKey; label: string }> = [
  { key: 'month', label: '本月' },
  { key: 'lastMonth', label: '上月' },
  { key: 'all', label: '全部' },
  { key: 'custom', label: '自定义' }
]

const rangeKey = ref<RangeKey>('month')
/** 自定义区间的日期（`YYYY-MM-DD`），与账本页日期控件的取值格式一致 */
const customRange = ref<[string, string] | null>(null)

/** 预设区间算成 ISO 上下界；`all` 不带条件 */
const range = computed<Pick<RaidFilter, 'from' | 'to'>>(() => {
  const iso = (value: dayjs.Dayjs, edge: 'start' | 'end'): string =>
    (edge === 'start' ? value.startOf('day') : value.endOf('day')).toISOString()

  if (rangeKey.value === 'month') {
    return { from: iso(dayjs(), 'start'), to: iso(dayjs(), 'end') }
  }
  if (rangeKey.value === 'lastMonth') {
    const last = dayjs().subtract(1, 'month')
    return { from: iso(last.startOf('month'), 'start'), to: iso(last.endOf('month'), 'end') }
  }
  if (rangeKey.value === 'custom' && customRange.value) {
    return { from: iso(dayjs(customRange.value[0]), 'start'), to: iso(dayjs(customRange.value[1]), 'end') }
  }
  return {}
})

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

/** 自定义区间起止颠倒就不查：查了只会得到全零，用户会以为是没数据 */
function pickRange(key: RangeKey): void {
  rangeKey.value = key
  if (key === 'custom' && !customRange.value) return
  void load()
}

function applyCustomRange(value: [string, string] | null): void {
  // 先校验再落地：颠倒了还写进 customRange，`range` 会变成一段 from > to 的区间，
  // 之后点卡片下钻就把这段坏区间带给账本页，两个页面各显示一套数字
  if (value && isRangeReversed(value[0], value[1])) {
    ElMessage.warning('开始日期不能晚于结束日期')
    // 换一个数组引用，日期控件才会退回上一次的有效值
    customRange.value = customRange.value ? [...customRange.value] : null
    return
  }

  customRange.value = value
  // 清空日期就退回「全部」：停在「自定义」却没有任何条件，区间文案会自相矛盾
  if (!value) {
    rangeKey.value = 'all'
    void load()
    return
  }
  void load()
}

/**
 * 下钻到账本：带上同一区间，并锁定「计入统计」。
 * 不锁的话账本合计会比统计卡多出被排除的场次，两个数字立刻对不上。
 */
function openLedger(character?: string): void {
  const query: Record<string, string> = { stats: 'included' }
  if (character) query.character = character
  if (range.value.from) query.from = range.value.from
  if (range.value.to) query.to = range.value.to
  void router.push({ name: 'ledger', query })
}

async function load(): Promise<void> {
  loading.value = true
  try {
    data.value = await window.electronAPI.stats.overview(range.value)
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
      <div class="range-row">
        <el-radio-group
          :model-value="rangeKey"
          size="small"
          @update:model-value="(value: string | number | boolean | undefined) => pickRange(value as RangeKey)"
        >
          <el-radio-button v-for="item in RANGE_LABELS" :key="item.key" :value="item.key">
            {{ item.label }}
          </el-radio-button>
        </el-radio-group>
        <el-date-picker
          v-if="rangeKey === 'custom'"
          :model-value="customRange"
          type="daterange"
          size="small"
          value-format="YYYY-MM-DD"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          @update:model-value="(value: unknown) => applyCustomRange(value as [string, string] | null)"
        />
      </div>

      <div class="stat-row">
        <div
          class="stat-card clickable"
          role="button"
          tabindex="0"
          title="到账本里看这些场次"
          @click="openLedger()"
          @keydown.enter="openLedger()"
        >
          <span class="label">场次</span>
          <strong>{{ overview.raidCount }}</strong>
          <span class="hint">{{ rangeText() }}</span>
        </div>
        <div
          class="stat-card clickable"
          role="button"
          tabindex="0"
          title="到账本里看这些场次"
          @click="openLedger()"
          @keydown.enter="openLedger()"
        >
          <span class="label">总收入</span>
          <strong>{{ money(overview.incomeTotal) }}</strong>
        </div>
        <div
          class="stat-card clickable"
          role="button"
          tabindex="0"
          title="到账本里看这些场次"
          @click="openLedger()"
          @keydown.enter="openLedger()"
        >
          <span class="label">总支出</span>
          <strong>{{ money(overview.expenseTotal) }}</strong>
        </div>
        <div
          class="stat-card clickable"
          role="button"
          tabindex="0"
          title="到账本里看这些场次"
          @click="openLedger()"
          @keydown.enter="openLedger()"
        >
          <span class="label">净收益</span>
          <strong :class="overview.netTotal >= 0 ? 'gain' : 'loss'">
            {{ money(overview.netTotal) }}
          </strong>
          <span class="hint">平均每场 {{ money(overview.avgNet) }}</span>
        </div>
      </div>

      <el-empty
        v-if="!hasData && !loading"
        :description="
          rangeKey === 'all'
            ? '还没有可统计的账。导入账本后，这里会按副本、角色和月份分开算。'
            : '这个区间还没有可统计的账，换个月份或切到「全部」看看。'
        "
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
            <li
              v-for="item in data?.byCharacter ?? []"
              :key="item.label"
              class="clickable"
              role="button"
              tabindex="0"
              :title="`在账本里只看「${item.label}」`"
              @click="openLedger(item.label)"
              @keydown.enter="openLedger(item.label)"
            >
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

.range-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

/* 可点的块只加一点点反馈：整块变灰会把「金额」这个主角压掉 */
.clickable {
  cursor: pointer;
  transition:
    border-color 0.15s ease-out,
    background-color 0.15s ease-out;
}

@media (hover: hover) and (pointer: fine) {
  .stat-card.clickable:hover,
  .bars li.clickable:hover {
    border-color: var(--el-color-primary-light-5);
  }

  .bars li.clickable:hover {
    background: var(--el-fill-color-lighter);
  }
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

/* 负外边距抵消内边距，悬停底色有边界但不改变原有排版节奏 */
.bars li {
  padding: 6px 8px;
  margin: -6px -8px;
  border-radius: 6px;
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

