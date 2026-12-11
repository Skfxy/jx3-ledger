<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import type { RaidFilter, StatBucket, StatisticsData } from '@shared/types'
import { isRangeReversed } from '@shared/date-range'
import PageShell from '@renderer/components/PageShell.vue'
import StatTrendChart from '@renderer/components/StatTrendChart.vue'
import { rankRows, type RankMetric } from '@renderer/utils/stat-charts'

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

const maxCharacter = computed(() => maxAbs(data.value?.byCharacter ?? []))

/** 折线看的是谁的走势：空串表示全部角色合计 */
const trendCharacter = ref('')
const trendCharacters = computed(() => (data.value?.byCharacter ?? []).map((item) => item.label))

// 换区间后这个角色可能一场都没有：留着旧值会让下拉框显示空白、
// 折线一路贴 0，看起来像「这个角色这几个月白干」，所以退回「全部角色」
watch(trendCharacters, (names) => {
  if (trendCharacter.value && !names.includes(trendCharacter.value)) {
    trendCharacter.value = ''
  }
})

/**
 * 折线的点：X 轴永远用「有数据的月份」这一份清单，
 * 这样切角色时轴不会缩，缺月补 0 而不是把线跳过去。
 */
const trendPoints = computed(() => {
  const all = data.value?.byMonth ?? []
  if (!trendCharacter.value) {
    return all.map((item) => ({ label: item.label, value: item.netTotal }))
  }
  const rows = data.value?.byMonthByCharacter ?? []
  const monthly = new Map(
    rows.filter((row) => row.character === trendCharacter.value).map((row) => [row.label, row.netTotal])
  )
  return all.map((item) => ({ label: item.label, value: monthly.get(item.label) ?? 0 }))
})

/** 副本排行榜的两种读法：比谁赚得多，或比谁开得多 */
const rankMetric = ref<RankMetric>('net')
const dungeonRank = computed(() => rankRows(data.value?.byDungeon ?? [], rankMetric.value))
const dungeonRows = computed(() => dungeonRank.value.rows)
const dungeonMax = computed(() => dungeonRank.value.max)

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

      <section v-if="hasData" class="panel trend-panel">
        <div class="panel-head">
          <h3>月度趋势</h3>
          <el-select v-model="trendCharacter" size="small" style="width: 132px">
            <el-option label="全部角色" value="" />
            <el-option v-for="name in trendCharacters" :key="name" :label="name" :value="name" />
          </el-select>
        </div>
        <StatTrendChart :points="trendPoints" />
      </section>

      <div v-if="hasData" class="columns">
        <section class="panel">
          <div class="panel-head">
            <h3>按副本</h3>
            <el-radio-group v-model="rankMetric" size="small">
              <el-radio-button value="net">净额</el-radio-button>
              <el-radio-button value="count">场次</el-radio-button>
            </el-radio-group>
          </div>
          <ul class="bars">
            <li v-for="item in dungeonRows" :key="item.label">
              <div class="bar-head">
                <span class="bar-label" :title="item.label">{{ item.label }}</span>
                <span
                  class="bar-value"
                  :class="rankMetric === 'net' && item.netTotal < 0 ? 'loss' : ''"
                >
                  {{ rankMetric === 'net' ? money(item.netTotal) : `${item.raidCount} 场` }}
                </span>
              </div>
              <div class="bar-track">
                <div
                  class="bar-fill"
                  :class="
                    rankMetric === 'count' ? 'count-bg' : item.netTotal >= 0 ? 'gain-bg' : 'loss-bg'
                  "
                  :style="{
                    width: barWidth(
                      rankMetric === 'net' ? item.netTotal : item.raidCount,
                      dungeonMax
                    )
                  }"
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
          <div class="panel-head">
            <h3>角色对比</h3>
          </div>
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

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.panel-head h3 {
  margin: 0;
}

.trend-panel .plot {
  margin-top: 4px;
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

/* 场次条不用正负色：它不是钱，颜色只用来区分「这是另一种口径」 */
.count-bg {
  background: var(--el-color-primary-light-3);
}

.bar-meta {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.gain {
  color: var(--el-color-success);
}

.loss {
  color: var(--el-color-danger);
}
</style>

