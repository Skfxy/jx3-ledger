<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { TableInstance } from 'element-plus'
import type {
  LedgerRowData,
  RaidExpenseItem,
  RaidExpenses,
  RaidFilter,
  RaidPage,
  RaidSortField
} from '@shared/types'
import { parseDungeonScale } from '@shared/dungeon-scale'
import PageShell from '@renderer/components/PageShell.vue'
import GoldText from '@renderer/components/GoldText.vue'
import ManualRaidDialog from '@renderer/components/ManualRaidDialog.vue'
import { useAppStore } from '@renderer/stores/app'
import { MOCK_EXPENSES, MOCK_ROWS } from '@renderer/mocks/ledger-mock'
import type { LedgerRow } from '@renderer/mocks/ledger-mock'
import { schoolOfXinfa, xinfaVisual } from '@renderer/utils/xinfa-icons'

const appStore = useAppStore()
const router = useRouter()
const route = useRoute()

/**
 * 账本页（E02-S2）。
 *
 * 取数只有一条路：把筛选条件交给主进程，拿回「当前页 + 同条件下的全量聚合」。
 * 渲染层不再全量拉库再自己 filter——1000 条时那样每次改筛选都要重排一遍。
 */

const isDev = import.meta.env.DEV
const showMock = ref(false)
const loading = ref(true)

const EMPTY_PAGE: RaidPage = {
  rows: [],
  total: 0,
  page: 1,
  pageSize: 50,
  aggregates: { count: 0, incomeTotal: 0, expenseTotal: 0, netTotal: 0 },
  facets: { characters: [], dungeons: [] }
}

const result = ref<RaidPage>(EMPTY_PAGE)

/** 筛选条件：只留角色与时间两个（2026-12-11 按用户要求精简），变化后由 applyFilters() 统一回第 1 页 */
const filter = reactive({
  character: '',
  range: null as [string, string] | null
})

const sort = reactive<{ by: RaidSortField; order: 'asc' | 'desc' }>({
  by: 'startedAt',
  order: 'desc'
})
const page = ref(1)
const pageSize = ref(50)

type PeriodKey = 'week' | 'month' | 'quarter' | 'all'
const periodOptions: Array<{ key: PeriodKey; label: string }> = [
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'quarter', label: '三个月' },
  { key: 'all', label: '全部' }
]

/** 快捷区间：按本地日期算，周日算作一周的最后一天，周一是一周起点 */
function periodRange(key: PeriodKey): [string, string] | null {
  const today = dayjs()
  if (key === 'week') {
    const monday = today.subtract((today.day() + 6) % 7, 'day')
    return [monday.format('YYYY-MM-DD'), today.format('YYYY-MM-DD')]
  }
  if (key === 'month') {
    return [today.startOf('month').format('YYYY-MM-DD'), today.format('YYYY-MM-DD')]
  }
  if (key === 'quarter') {
    return [today.subtract(3, 'month').format('YYYY-MM-DD'), today.format('YYYY-MM-DD')]
  }
  return null
}

/** 当前筛选区间正好等于某个快捷区间时高亮它，否则（自定义/URL 带入）不加高亮 */
const activePeriod = computed<PeriodKey | null>(() => {
  for (const option of periodOptions) {
    const range = periodRange(option.key)
    if (!range && !filter.range) return option.key
    if (
      range &&
      filter.range &&
      range[0] === filter.range[0] &&
      range[1] === filter.range[1]
    ) {
      return option.key
    }
  }
  return null
})

function setPeriod(key: PeriodKey): void {
  if (showMock.value) return
  filter.range = periodRange(key)
  applyFilters()
}

/**
 * 从其他页面跳过来时，URL 里带着筛选条件（角色页带 `?character=`，
 * 统计页还带 `?from=&to=`），落地就把筛选项填上。
 * URL 是外部输入：只认字符串，数组 / 空值一律忽略，绝不原样塞进查询条件。
 */
function queryText(key: string): string {
  const value = route.query[key]
  return typeof value === 'string' ? value.trim() : ''
}

/** 区间用 `YYYY-MM-DD` 喂给日期控件；ISO 时间串先转成日期再交给它 */
function applyRouteQuery(): boolean {
  let changed = false

  const name = queryText('character')
  if (name && name !== filter.character) {
    filter.character = name
    changed = true
  }

  const from = queryText('from')
  const to = queryText('to')
  if (from && to && dayjs(from).isValid() && dayjs(to).isValid()) {
    const range: [string, string] = [dayjs(from).format('YYYY-MM-DD'), dayjs(to).format('YYYY-MM-DD')]
    if (!filter.range || filter.range[0] !== range[0] || filter.range[1] !== range[1]) {
      filter.range = range
      changed = true
    }
  }

  if (!changed) return false
  page.value = 1
  return true
}

const canEdit = computed(() => !showMock.value)
const manualOpen = ref(false)

const tableRef = ref<TableInstance>()

/**
 * 行内改账（E02-S4）：同时只允许编辑一个格子。
 * 编辑值用字符串存，才分得清「清空」和「0」——这两个的后果完全不同。
 */
const editing = ref<{ id: number; field: 'income' | 'expense' } | null>(null)
const editValue = ref('')
const saving = ref(false)
const deletingId = ref<number | null>(null)

/**
 * 支出明细按场次缓存：展开一次就够，反复折叠不再打主进程。
 * 每次重新查询账本都清掉——行上的金额可能已经变了，旧明细不能再拿来解释新金额。
 */
const expenses = ref<Record<number, RaidExpenses>>({})

let unsubscribe: (() => void) | null = null

/** 示例数据只是排布参考，不参与筛选与分页，所以单独算一页出来 */
const mockPage = computed<RaidPage>(() => {
  const rows = MOCK_ROWS.map(mockToRow)
  const aggregates = rows.reduce(
    (acc, row) => {
      if (!row.includeInStats) return acc
      return {
        count: acc.count + 1,
        incomeTotal: acc.incomeTotal + row.income,
        expenseTotal: acc.expenseTotal + row.expense,
        netTotal: acc.netTotal + row.net
      }
    },
    { count: 0, incomeTotal: 0, expenseTotal: 0, netTotal: 0 }
  )
  return { ...EMPTY_PAGE, rows, total: rows.length, pageSize: rows.length, aggregates }
})

function mockToRow(row: LedgerRow): LedgerRowData {
  return {
    id: row.id,
    character: row.character,
    server: row.server,
    xinfa: row.xinfa,
    dungeon: row.dungeon,
    difficulty: row.difficulty === '—' ? '' : row.difficulty,
    playerCount: row.playerCount,
    scale: parseDungeonScale(row.dungeon),
    income: row.income,
    expense: row.expense,
    net: row.net,
    startedAt: row.startedAt,
    // 示例数据没有明细来源，按「全部是底薪 / 竞拍」呈现，胶囊只是用来试排布
    endedAt: row.endedAt ?? row.startedAt,
    note: row.note ?? '',
    salary: row.income,
    subsidy: 0,
    trade: row.expense,
    status: row.status,
    source: row.source,
    includeInStats: row.status !== 'excluded'
  }
}

const view = computed<RaidPage>(() => (showMock.value ? mockPage.value : result.value))
const rows = computed(() => view.value.rows)

function buildFilter(): RaidFilter {
  const range = filter.range
  return {
    character: filter.character || undefined,
    from: range?.[0] ? dayjs(range[0]).startOf('day').toISOString() : undefined,
    to: range?.[1] ? dayjs(range[1]).endOf('day').toISOString() : undefined,
    sortBy: sort.by,
    sortOrder: sort.order,
    page: page.value,
    pageSize: pageSize.value
  }
}

/** 只有角色与时间两个条件（决定空态该说"没有记录"还是"没有符合条件的记录"） */
const hasFilter = computed(() => Boolean(filter.character) || Boolean(filter.range))

async function load(): Promise<void> {
  if (showMock.value) return
  loading.value = true
  try {
    result.value = await window.electronAPI.ledger.query(buildFilter())
    expenses.value = {}
  } catch (error) {
    console.error('[ledger] 查询账本失败:', error)
  } finally {
    loading.value = false
  }
}

function applyFilters(): void {
  page.value = 1
  void load()
}

function resetFilters(): void {
  filter.character = ''
  filter.range = null
  applyFilters()
}

function onSortChange(payload: {
  prop: string | null
  order: 'ascending' | 'descending' | null
}): void {
  if (!payload.order) {
    sort.by = 'startedAt'
    sort.order = 'desc'
  } else {
    sort.by = payload.prop as RaidSortField
    sort.order = payload.order === 'ascending' ? 'asc' : 'desc'
  }
  page.value = 1
  void load()
}

onMounted(() => {
  applyRouteQuery()
  void load()
  unsubscribe = window.electronAPI.ledger.onChanged(() => {
    if (!showMock.value) void load()
  })
})

// 同一页面内再点一次下钻（比如从统计页换了个角色）也要落筛选，所以监听整串 query
watch(
  () => route.query,
  () => {
    if (applyRouteQuery() && !showMock.value) void load()
  }
)

onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
})

const characters = computed(() => (showMock.value ? [] : view.value.facets.characters))

/** 门派生出的角色分类已删：心法图标本身就是门派标识（用户 2026-12-11 定） */
function schoolOf(row: LedgerRowData): string {
  return schoolOfXinfa(row.xinfa) || '未识别'
}

function visualOf(row: LedgerRowData): ReturnType<typeof xinfaVisual> {
  return xinfaVisual(row.xinfa)
}

/** 列表按「结束时刻」展示：聊天补账的场次有结束时间，手记的退回开始时间 */
function atOf(row: LedgerRowData): string {
  return row.endedAt || row.startedAt
}

function dateOf(row: LedgerRowData): string {
  const at = dayjs(atOf(row))
  // 跨年的老账只写 MM-DD 会分不清，只有当年才省掉年份
  return at.year() === dayjs().year() ? at.format('MM-DD') : at.format('YYYY-MM-DD')
}

function timeOf(row: LedgerRowData): string {
  return dayjs(atOf(row)).format('HH:mm')
}

/**
 * 副标题只留难度。
 * 脱敏之后聊天里拿不到人数，也不再按 10 人门槛排除 5 人本，
 * 「X 人 · 不计入统计」这两个说法都作废了。
 */
function teamLine(row: LedgerRowData): string {
  return row.difficulty ?? ''
}

/** 来源列：这笔账是从聊天记录自动认出来的，还是自己补记的 */
function sourceText(row: LedgerRowData): string {
  return row.source === 'manual' ? '手动补充' : '自动识别'
}

function rowClass(payload: { row: LedgerRowData }): string {
  const classes: string[] = []
  if (payload.row.status === 'excluded') classes.push('is-excluded')
  // 没有支出的场次、以及人工补录的场次都没有可展开的东西，箭头留着只会让人白点一次
  if (payload.row.source === 'manual' || !(payload.row.expense > 0)) classes.push('row-no-expand')
  return classes.join(' ')
}

/** 点支出数字直接展开：比让用户去找最左边那条细箭头好找 */
function toggleExpense(row: LedgerRowData): void {
  if (row.source === 'manual' || !(row.expense > 0) || !tableRef.value) return
  tableRef.value.toggleRowExpansion(row)
}

async function onExpandChange(row: LedgerRowData, expanded: LedgerRowData[]): Promise<void> {
  const opened = expanded.some((item) => item.id === row.id)
  if (!opened || expenses.value[row.id]) return
  // 示例数据不碰库：它的明细是硬编码的，打 IPC 只会拿到一条空结果
  if (showMock.value) return
  try {
    const detail = await window.electronAPI.ledger.expenses(row.id)
    expenses.value = { ...expenses.value, [row.id]: detail }
  } catch (error) {
    console.error('[ledger] 读取支出明细失败:', error)
    expenses.value = { ...expenses.value, [row.id]: { items: [], total: 0 } }
  }
}

function hasExpenseData(id: number): boolean {
  return Boolean(expenses.value[id]) || (showMock.value && Boolean(MOCK_EXPENSES[id]))
}

function expenseItems(id: number): RaidExpenseItem[] {
  return expenses.value[id]?.items ?? MOCK_EXPENSES[id]?.items ?? []
}

function isEditing(row: LedgerRowData, field: 'income' | 'expense'): boolean {
  return editing.value?.id === row.id && editing.value.field === field
}

/** 已排除的场次不改金额：它本来就不进统计，改它等于把矛盾藏起来 */
function canAdjust(row: LedgerRowData): boolean {
  return canEdit.value && row.status !== 'excluded'
}

function startEdit(row: LedgerRowData, field: 'income' | 'expense'): void {
  if (!canAdjust(row)) return
  editing.value = { id: row.id, field }
  editValue.value = String(field === 'income' ? row.income : row.expense)
}

function cancelEdit(): void {
  editing.value = null
  editValue.value = ''
}

async function commitEdit(): Promise<void> {
  const target = editing.value
  if (!target || saving.value) return

  const raw = editValue.value.trim().replace(/,/g, '')
  // 只认非负数字：`-100`、`12a`、空串一律不提交，也不清掉用户已经打的字
  if (raw === '' || !/^\d+(\.\d+)?$/.test(raw)) {
    ElMessage.warning('填一个不小于 0 的数字')
    return
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) {
    ElMessage.warning('填一个不小于 0 的数字')
    return
  }

  // 先把编辑态收掉：Enter 与 blur 会连着触发两次，这里不给第二次机会
  editing.value = null
  saving.value = true
  try {
    const result = await window.electronAPI.ledger.adjust(target.id, target.field, value)
    if (!result.ok) {
      ElMessage.error(result.reason)
      // 失败退回编辑态：用户不用重新点一遍铅笔
      editing.value = target
      return
    }
    ElMessage.success('已保存')
    await load()
  } catch (error) {
    console.error('[ledger] 修改金额失败:', error)
    ElMessage.error('保存失败，详情见日志')
    editing.value = target
  } finally {
    saving.value = false
  }
}

/** 表格底部合计：只算当前页，与页面上看到的行一致 */
function summaryMethod(payload: { columns: Array<{ property?: string; label?: string }> }): string[] {
  const sums: string[] = []
  payload.columns.forEach((column, index) => {
    // 「本页合计」四个字放在「日期」那一列，展开箭头列太窄塞不下
    if (column.label === '日期') {
      sums[index] = '本页合计'
      return
    }
    switch (column.property) {
      case 'income':
        sums[index] = money(total('income'))
        break
      case 'expense':
        sums[index] = money(total('expense'))
        break
      case 'net':
        sums[index] = money(total('net'), true)
        break
      default:
        sums[index] = ''
    }
  })
  return sums
}

/**
 * 表格合计行的金额。
 *
 * Element Plus 把 summary-method 的返回值直接塞进 `h('div', [值])`，所以给 VNode
 * 也能正常渲染；类型上它只声明了 `string[]`，这里显式绕过去，注释留个说明。
 */
function money(value: number, showPlus = false): string {
  return h(GoldText, { value, showPlus }) as unknown as string
}

function total(field: 'income' | 'expense' | 'net'): number {
  return rows.value.reduce((acc, row) => acc + row[field], 0)
}

const emptyText = computed(() => {
  if (loading.value) return '正在读取账本…'
  if (!appStore.configured) return '这台机器还没告诉工具游戏装在哪，所以目前不会记录任何场次。'
  if (appStore.config?.missing) return '游戏目录已失效，重选目录后会继续记账，历史记录不受影响。'
  return '配置好了，打一场副本就会自动出现。'
})

function goSetup(): void {
  void router.push('/setup')
}

async function askDeleteRaid(row: LedgerRowData): Promise<void> {
  if (!canEdit.value || deletingId.value !== null) return
  try {
    await ElMessageBox.confirm(
      `${row.character} · ${row.dungeon}\n日期：${dateOf(row)} ${timeOf(row)} · 净额：${row.net.toLocaleString('zh-CN')} 金\n\n删除后无法恢复，自动识别产生的记录也不会再被重新导入。`,
      '删除这条账目？',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }
  deletingId.value = row.id
  try {
    const res = await window.electronAPI.ledger.deleteRaid(row.id)
    if (!res.ok) {
      ElMessage.error(res.reason ?? '删除失败')
      return
    }
    if (editing.value?.id === row.id) cancelEdit()
    const next = { ...expenses.value }
    delete next[row.id]
    expenses.value = next
    ElMessage.success('已删除账目')
    await load()
  } catch (error) {
    console.error('[ledger] 删除账目失败:', error)
    ElMessage.error('删除失败，详情见日志')
  } finally {
    deletingId.value = null
  }
}

function goRaidDetail(row: LedgerRowData): void {
  void router.push(`/raid/${row.id}`)
}
</script>

<template>
  <PageShell
    eyebrow="个人账本"
    title="我的账本"
    description="每场副本一条记录：日期、角色、副本、收入、支出、净额，以及这笔账是自动识别还是手动补记的。"
    bare
  >
    <div class="ledger">
      <section class="stats">
        <div class="stat-card">
          <div class="stat-top">
            <span class="stat-label">账本场次</span>
            <span class="stat-tag">当前范围</span>
          </div>
          <div class="stat-value">{{ view.aggregates.count }}<small>场</small></div>
          <div class="stat-foot">当前筛选范围内全部记录</div>
        </div>

        <div class="stat-card">
          <div class="stat-top">
            <span class="stat-label">总收入</span>
            <span class="stat-tag green">已到账</span>
          </div>
          <div class="stat-value green">
            <GoldText :value="view.aggregates.incomeTotal" />
          </div>
          <div class="stat-foot">当前筛选范围内 · 仅含实际到账</div>
        </div>

        <div class="stat-card">
          <div class="stat-top">
            <span class="stat-label">总支出</span>
            <span class="stat-tag rose">已花费</span>
          </div>
          <div class="stat-value">
            <GoldText :value="view.aggregates.expenseTotal" />
          </div>
          <div class="stat-foot">当前筛选范围内 · 只认你花出去的钱</div>
        </div>

        <div class="stat-card">
          <div class="stat-top">
            <span class="stat-label">总净额</span>
            <span class="stat-tag slate">净收益</span>
          </div>
          <div
            class="stat-value"
            :class="view.aggregates.netTotal > 0 ? 'green' : view.aggregates.netTotal < 0 ? 'rose' : ''"
          >
            <GoldText :value="view.aggregates.netTotal" show-plus />
          </div>
          <div class="stat-foot">收入 − 支出，含列表全部场次</div>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div class="panel-title">
            <h2>账本明细</h2>
            <span class="count-pill">共 {{ view.total }} 条记录</span>
          </div>
          <div class="segmented">
            <button
              v-for="option in periodOptions"
              :key="option.key"
              type="button"
              :class="{ active: activePeriod === option.key }"
              :disabled="showMock"
              @click="setPeriod(option.key)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="toolbar">
          <el-select
            v-model="filter.character"
            class="filter"
            size="small"
            placeholder="全部角色"
            clearable
            :disabled="showMock"
            @change="applyFilters"
          >
            <el-option v-for="name in characters" :key="name" :label="name" :value="name" />
          </el-select>

          <el-date-picker
            v-model="filter.range"
            class="range"
            size="small"
            type="daterange"
            value-format="YYYY-MM-DD"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            :disabled="showMock"
            @change="applyFilters"
          />

          <div class="spacer" />

          <el-button v-if="showMock" link type="info" @click="showMock = !showMock">
            看空态
          </el-button>

          <el-tooltip content="人工补记一场：忘了开工具也能入账" placement="top">
            <span>
              <el-button
                size="small"
                type="primary"
                :disabled="showMock"
                data-testid="manual-button"
                @click="manualOpen = true"
              >
                <el-icon><Plus /></el-icon>
                记一笔
              </el-button>
            </span>
          </el-tooltip>
        </div>

        <div v-if="rows.length > 0 || loading" class="table-wrap">
          <el-table
            ref="tableRef"
            v-loading="loading"
            :data="rows"
            row-key="id"
            size="small"
            class="table"
            :row-class-name="rowClass"
            show-summary
            :summary-method="summaryMethod"
            @sort-change="onSortChange"
            @expand-change="onExpandChange"
          >
            <el-table-column type="expand" width="26">
              <template #default="{ row }">
                <div class="expense-detail">
                  <template v-if="hasExpenseData(row.id)">
                    <span class="detail-label">支出明细</span>
                    <div class="expense-items">
                      <div
                        v-for="(item, index) in expenseItems(row.id)"
                        :key="index"
                        class="expense-chip"
                      >
                        <span class="expense-name">{{ item.label }}</span>
                        <GoldText class="expense-amount" :value="item.amount" />
                      </div>
                      <p v-if="expenseItems(row.id).length === 0" class="expense-empty">
                        这一场没有支出
                      </p>
                    </div>
                  </template>
                  <p v-else class="expense-empty">正在读明细…</p>
                </div>
              </template>
            </el-table-column>

            <!-- 列序按「哪天 → 谁 → 打了什么 → 多少钱 → 钱怎么来的」走 -->
            <el-table-column prop="endedAt" label="日期" width="90" sortable="custom">
              <template #default="{ row }">
                <div class="date-cell">
                  <span class="date-main mono">{{ dateOf(row) }}</span>
                  <span class="date-sub mono">{{ timeOf(row) }}</span>
                </div>
              </template>
            </el-table-column>

            <el-table-column prop="character" label="角色" min-width="182" sortable="custom">
              <template #default="{ row }">
                <div class="character">
                  <img
                    v-if="visualOf(row).url"
                    class="xinfa-icon"
                    :src="visualOf(row).url!"
                    :alt="row.xinfa"
                    :title="`${schoolOf(row)} · ${row.xinfa}`"
                  />
                  <span
                    v-else
                    class="xinfa-fallback"
                    :style="{ backgroundColor: visualOf(row).color }"
                    :title="row.xinfa || '未识别心法'"
                  >
                    {{ visualOf(row).short }}
                  </span>
                  <div class="character-text">
                    <!-- 排除状态并进角色这一格；来源另成一列，不再在这里重复标「手记」 -->
                    <span class="character-name">
                      {{ row.character }}
                      <span v-if="row.status === 'excluded'" class="mini-tag danger">已排除</span>
                    </span>
                    <span class="character-sub">{{ row.server }}</span>
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column prop="dungeon" label="副本" min-width="142" sortable="custom">
              <template #default="{ row }">
                <div class="dungeon">
                  <span class="dungeon-name" :title="row.dungeon">{{ row.dungeon }}</span>
                </div>
                <span v-if="teamLine(row)" class="dungeon-sub">
                  {{ teamLine(row) }}
                </span>
              </template>
            </el-table-column>

            <el-table-column
              prop="income"
              label="个人收入"
              width="132"
              align="right"
              sortable="custom"
            >
              <template #default="{ row }">
                <div v-if="isEditing(row, 'income')" class="cell-editor">
                  <el-input
                    v-model="editValue"
                    size="small"
                    autofocus
                    :disabled="saving"
                    data-testid="income-input"
                    @keyup.enter="commitEdit"
                    @keyup.esc="cancelEdit"
                    @blur="commitEdit"
                  />
                </div>
                <div v-else class="cell-money">
                  <span :class="row.income > 0 ? 'money-in' : 'dim'">
                    <GoldText :value="row.income" />
                  </span>
                  <el-icon
                    v-if="canAdjust(row)"
                    class="pencil"
                    data-testid="income-edit"
                    @click="startEdit(row, 'income')"
                  >
                    <EditPen />
                  </el-icon>
                </div>
              </template>
            </el-table-column>

            <el-table-column
              prop="expense"
              label="个人支出"
              width="132"
              align="right"
              sortable="custom"
            >
              <template #default="{ row }">
                <div v-if="isEditing(row, 'expense')" class="cell-editor">
                  <el-input
                    v-model="editValue"
                    size="small"
                    autofocus
                    :disabled="saving"
                    data-testid="expense-input"
                    @keyup.enter="commitEdit"
                    @keyup.esc="cancelEdit"
                    @blur="commitEdit"
                  />
                </div>
                <div v-else class="cell-money">
                  <el-tooltip
                    v-if="row.expense > 0"
                    content="点开看这笔钱买到了什么"
                    placement="top"
                  >
                    <span
                      class="money-out expense-link"
                      data-testid="expense-toggle"
                      @click="toggleExpense(row)"
                    >
                      <GoldText :value="row.expense" />
                    </span>
                  </el-tooltip>
                  <span v-else class="dim"><GoldText :value="row.expense" /></span>
                  <el-icon
                    v-if="canAdjust(row)"
                    class="pencil"
                    data-testid="expense-edit"
                    @click="startEdit(row, 'expense')"
                  >
                    <EditPen />
                  </el-icon>
                </div>
              </template>
            </el-table-column>

            <el-table-column prop="net" label="净额" width="130" align="right" sortable="custom">
              <template #default="{ row }">
                <span class="net" :class="{ positive: row.net > 0, negative: row.net < 0 }">
                  <GoldText :value="row.net" show-plus />
                </span>
              </template>
            </el-table-column>

            <!-- 钱是怎么进来的：自动从聊天记录识别，还是自己补记 -->
            <el-table-column label="来源" width="96">
              <template #default="{ row }">
                <span class="source-tag" :class="row.source === 'manual' ? 'is-manual' : ''">
                  {{ sourceText(row) }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="112" align="center">
              <template #default="{ row }">
                <el-button link type="primary" size="small" @click="goRaidDetail(row)">查看</el-button>
                <el-button
                  v-if="canEdit"
                  link
                  type="danger"
                  size="small"
                  :loading="deletingId === row.id"
                  data-testid="raid-delete"
                  @click.stop="askDeleteRaid(row)"
                >
                  删除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- 空库：新手引导。筛不出东西是另一回事，别把两件事混成一句话 -->
        <div v-else-if="!hasFilter" class="empty">
          <p class="empty-title">还没有账本记录</p>
          <p class="empty-desc">{{ emptyText }}</p>

          <ol class="empty-steps">
            <li class="empty-step">
              <span class="step-index">1</span>
              <div class="step-text">
                <span class="step-title">选一次游戏目录</span>
                <span class="step-desc">指向剑网三安装位置，工具只读，不改游戏文件</span>
              </div>
            </li>
            <li class="empty-step">
              <span class="step-index">2</span>
              <div class="step-text">
                <span class="step-title">正常打完一场副本</span>
                <span class="step-desc">游戏写入金团记录时，工具自动收下来</span>
              </div>
            </li>
            <li class="empty-step">
              <span class="step-index">3</span>
              <div class="step-text">
                <span class="step-title">回来核对金额</span>
                <span class="step-desc">收入、花费、净额都能手动修正</span>
              </div>
            </li>
          </ol>

          <el-button type="primary" @click="goSetup">去配置游戏目录</el-button>
          <el-button v-if="isDev" link type="info" @click="showMock = !showMock">
            {{ showMock ? '看空态' : '看示例数据' }}
          </el-button>
        </div>

        <!-- 有筛选但没命中：给一条退路，别把人扔回新手引导 -->
        <div v-else class="empty">
          <p class="empty-title">没有符合条件的记录</p>
          <p class="empty-desc">当前筛选条件下一条都没有。换个范围，或者清掉筛选看看全部。</p>
          <el-button @click="resetFilters">清空筛选</el-button>
        </div>

        <div v-if="rows.length > 0 || hasFilter" class="pager">
          <span v-if="showMock" class="pager-note">示例数据不分页</span>
          <template v-else>
            <span class="pager-note">
              共 {{ view.total }} 条，全部合计
              <GoldText :value="view.aggregates.netTotal" show-plus size="sm" />
            </span>
            <el-pagination
              v-model:current-page="page"
              v-model:page-size="pageSize"
              :total="view.total"
              :page-sizes="[20, 50, 100, 200]"
              layout="sizes, prev, pager, next"
              size="small"
              background
              @current-change="load"
              @size-change="applyFilters"
            />
          </template>
        </div>
      </section>
    </div>
  </PageShell>

  <!-- 拆分 / 合并 / 最近改账三个入口已按 2026-12-11 的精简要求撤下：
       对应 IPC 仍留在主进程，需要时在工具栏加回按钮即可 -->
  <ManualRaidDialog v-model="manualOpen" @done="load" />
</template>

<style scoped>
.ledger {
  display: flex;
  flex-direction: column;
  gap: 14px;
  flex: 1;
  min-height: 0;
}

/* ===== 顶部四张指标卡 ===== */
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  flex: none;
}

.stat-card {
  position: relative;
  overflow: hidden;
  padding: 15px 16px 14px;
  border: 1px solid var(--app-line);
  border-radius: 18px;
  background: var(--app-card);
  box-shadow: var(--app-shadow-card);
}

.stat-card::after {
  content: '';
  position: absolute;
  right: -32px;
  top: -36px;
  width: 104px;
  height: 104px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(103, 122, 255, 0.1), transparent 68%);
  pointer-events: none;
}

.stat-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.stat-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--app-text-2);
}

.stat-tag {
  flex: none;
  padding: 2px 8px;
  border-radius: 999px;
  background: #eef1ff;
  color: #5263e8;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.stat-tag.green {
  background: #e8f8f0;
  color: #0d8f5b;
}

.stat-tag.rose {
  background: #ffeef2;
  color: #d63f5d;
}

.stat-tag.slate {
  background: #f1f4fa;
  color: #6c7690;
}

.stat-value {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 35px;
  color: var(--app-text);
  font-size: 25px;
  font-weight: 800;
  letter-spacing: -0.5px;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.stat-value small {
  margin-left: 2px;
  color: var(--app-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0;
}

.stat-value.green {
  color: var(--app-success);
}

.stat-value.rose {
  color: var(--app-danger);
}

.stat-foot {
  margin-top: 7px;
  color: var(--app-muted);
  font-size: 11px;
}

/* ===== 明细面板：白卡 + 分段筛选 + 表格 ===== */
.panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
  min-height: 0;
  padding: 16px 18px 14px;
  border: 1px solid var(--app-line);
  border-radius: 18px;
  background: var(--app-card);
  box-shadow: var(--app-shadow-card);
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.panel-title {
  display: flex;
  align-items: center;
  gap: 9px;
}

.panel-title h2 {
  margin: 0;
  color: var(--app-text);
  font-size: 17px;
  font-weight: 800;
  letter-spacing: -0.2px;
}

.count-pill {
  padding: 2px 9px;
  border: 1px solid #e8ecf6;
  border-radius: 999px;
  background: #f2f5fc;
  color: #697389;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.segmented {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border: 1px solid #e9edf7;
  border-radius: 999px;
  background: #f1f4fb;
}

.segmented button {
  padding: 5px 13px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #687287;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    color 0.16s ease,
    box-shadow 0.16s ease;
}

.segmented button:hover:not(:disabled) {
  color: var(--app-primary);
}

.segmented button.active {
  background: var(--app-grad);
  color: #fff;
  box-shadow: 0 4px 10px rgba(80, 105, 255, 0.28);
}

.segmented button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

/* ===== 筛选工具栏 ===== */
.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
}

.filter {
  width: 136px;
}

.range {
  width: 236px;
}

.spacer {
  flex: 1;
}

.toolbar :deep(.el-select__wrapper),
.toolbar :deep(.el-input__wrapper) {
  min-height: 32px;
  border-radius: 10px;
  background: #f8f9fd;
  box-shadow: 0 0 0 1px #e4e9f4 inset;
  font-size: 12px;
}

.toolbar :deep(.el-select__wrapper.is-focused),
.toolbar :deep(.el-input__wrapper.is-focus) {
  background: #fff;
  box-shadow:
    0 0 0 1px #8f9fff inset,
    0 0 0 3px rgba(91, 108, 255, 0.12);
}

.toolbar :deep(.el-date-editor .el-range-input) {
  font-size: 12px;
  background: transparent;
}

.toolbar :deep(.el-date-editor .el-range-separator) {
  color: var(--app-muted);
}

.toolbar .el-button .el-icon {
  margin-right: 4px;
}

/* ===== 表格 ===== */
.table-wrap {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--app-line-soft);
  border-radius: 14px;
}

.table {
  flex: 1;
  min-height: 0;
  width: 100%;
  --el-table-bg-color: transparent;
  --el-table-tr-bg-color: transparent;
  --el-table-header-bg-color: #fafbfe;
  --el-table-row-hover-bg-color: #f8faff;
  --el-table-border-color: #f1f3f9;
  --el-table-header-text-color: #8a93a7;
  --el-table-text-color: #2c3445;
}

.table :deep(.el-table__inner-wrapper::before) {
  display: none;
}

.table :deep(th.el-table__cell) {
  padding: 10px 0;
  border-bottom: 1px solid var(--app-line);
  background: #fafbfe;
  color: #8a93a7;
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.2px;
}

.table :deep(td.el-table__cell) {
  padding: 12px 0;
  border-bottom: 1px solid #f1f3f9;
}

.table :deep(.el-table__body tr:last-child > td.el-table__cell) {
  border-bottom: 0;
}

.table :deep(.el-table__body tr:hover > td.el-table__cell) {
  background-color: #f8faff;
}

.table :deep(.el-table__footer-wrapper td.el-table__cell) {
  padding: 11px 0;
  border-top: 1px solid var(--app-line);
  background: #fafbfe;
  color: #333c4f;
  font-weight: 700;
}

.table :deep(.el-table__footer .cell) {
  color: #333c4f;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.date-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.35;
}

.date-main {
  color: #2c3445;
  font-size: 13px;
  font-weight: 600;
}

.date-sub {
  color: #929bb0;
  font-size: 11px;
}

.character {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.xinfa-icon {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  object-fit: cover;
  box-shadow:
    0 4px 9px rgba(60, 72, 120, 0.14),
    0 0 0 1px #edf0f8;
}

.xinfa-fallback {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  box-shadow: 0 4px 9px rgba(60, 72, 120, 0.14);
}

.character-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  line-height: 1.35;
}

.character-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: #252c3c;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.character-sub {
  color: #8f98ab;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mini-tag {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}

.mini-tag.danger {
  background: #ffeef2;
  color: #d63f5d;
}

.dungeon {
  line-height: 1.4;
}

.dungeon-name {
  display: block;
  max-width: 100%;
  overflow: hidden;
  color: #252c3c;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dungeon-sub {
  display: inline-block;
  max-width: 100%;
  margin-top: 4px;
  padding: 1px 6px;
  overflow: hidden;
  border-radius: 5px;
  background: #f3f6fc;
  color: #7c869b;
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  background: #e8f8f0;
  color: #0d8f5b;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}

.source-tag.is-manual {
  background: #fff4df;
  color: #b3730b;
}

.cell-money {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-right: 14px;
  font-size: 14.5px;
  font-weight: 700;
  letter-spacing: -0.2px;
  font-variant-numeric: tabular-nums;
}

.money-in {
  color: var(--app-success);
}

.money-out {
  color: #2b3344;
}

.cell-money .dim {
  color: #a0a8b9;
  font-size: 13px;
  font-weight: 500;
}

.expense-link {
  cursor: pointer;
  border-bottom: 1px dashed rgba(43, 51, 68, 0.28);
  line-height: 1.25;
  transition: color 0.15s ease;
}

.expense-link:hover {
  color: var(--app-primary);
  border-bottom-color: var(--app-primary);
}

/* 铅笔平时藏起来，hover 整行时才轻推一把显出来，避免一屏灰点抢数字的戏 */
.pencil {
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  opacity: 0.35;
  color: var(--app-muted);
  cursor: pointer;
  transition:
    opacity 0.15s ease,
    color 0.15s ease;
}

.table :deep(.el-table__row:hover) .pencil {
  opacity: 1;
}

.pencil:hover {
  color: var(--app-primary);
}

/* 行内编辑：输入框保持右对齐，和只在数字上动手的习惯对齐 */
.cell-editor {
  display: flex;
  justify-content: flex-end;
}

.cell-editor :deep(.el-input) {
  width: 98px;
}

.cell-editor :deep(.el-input__wrapper) {
  padding: 0 6px;
  border-radius: 8px;
}

.cell-editor :deep(.el-input__inner) {
  text-align: right;
  font-size: 12px;
  font-weight: 600;
}

.net {
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.2px;
  color: #2c3445;
}

.net.positive {
  color: #242b3a;
}

.net.negative {
  color: var(--app-danger);
}

/* 排除场次弱化显示，但别低到看不清名字（还要能点进去改回来） */
.table :deep(.row-excluded) {
  opacity: 0.58;
}

.table :deep(.row-excluded:hover) {
  opacity: 1;
}

/* 没有支出明细的行不显示展开箭头，也别留一块死缩进 */
.table :deep(.row-no-expand .el-table__expand-icon) {
  display: none;
}

/* ===== 展开后的支出明细 ===== */
.expense-detail {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 16px 12px 46px;
  background: #f8f9fe;
}

.detail-label {
  color: #8a93a7;
  font-size: 11px;
  font-weight: 600;
}

.expense-items {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.expense-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border: 1px solid #e7ebf6;
  border-radius: 10px;
  background: #fff;
  color: #4b556a;
  font-size: 12px;
  box-shadow: 0 2px 6px rgba(84, 102, 170, 0.04);
}

.expense-amount {
  color: var(--app-danger);
  font-weight: 700;
}

.expense-empty {
  margin: 0;
  color: var(--app-muted);
  font-size: 12px;
}

/* ===== 空态引导 ===== */
.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 20px 44px;
  text-align: center;
}

.empty-title {
  margin: 0 0 6px;
  font-size: 16px;
  font-weight: 600;
  color: var(--app-text);
}

.empty-desc {
  margin: 0 0 18px;
  max-width: 420px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--app-text-2);
}

.empty-steps {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(100%, 360px);
  margin: 0 0 20px;
  padding: 0;
  list-style: none;
  text-align: left;
}

.empty-step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.step-index {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #eef1ff;
  color: var(--app-primary);
  font-size: 11px;
  font-weight: 700;
}

.step-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.step-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--app-text);
}

.step-desc {
  font-size: 12px;
  color: var(--app-muted);
}

/* ===== 分页 ===== */
.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex: none;
  flex-wrap: wrap;
  padding-top: 2px;
}

.pager-note {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #778196;
}

.pager :deep(.el-pagination) {
  --el-pagination-bg-color: #fff;
  --el-pagination-button-disabled-bg-color: #fff;
  font-weight: 600;
}

.pager :deep(.el-pagination.is-background .el-pager li) {
  min-width: 28px;
  height: 28px;
  border: 1px solid #e4e9f4;
  border-radius: 9px;
  background: #fff;
  color: #657087;
  font-size: 12px;
  font-weight: 600;
}

.pager :deep(.el-pagination.is-background .el-pager li.is-active) {
  border-color: transparent;
  background: var(--app-grad);
  color: #fff;
  box-shadow: 0 4px 10px rgba(80, 105, 255, 0.26);
}

.pager :deep(.el-pagination.is-background .btn-prev),
.pager :deep(.el-pagination.is-background .btn-next) {
  border: 1px solid #e4e9f4;
  border-radius: 9px;
  background: #fff;
}

.pager :deep(.el-pagination .el-select__wrapper) {
  min-height: 28px;
  border-radius: 8px;
  font-size: 11.5px;
}

@media (max-width: 1080px) {
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .stats {
    grid-template-columns: 1fr;
  }
}
</style>
