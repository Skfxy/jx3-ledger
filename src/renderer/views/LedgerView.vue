<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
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

/** 团队规模那行：人数是真实分配人数，比副本名里的前缀可信 */
function teamLine(row: LedgerRowData): string {
  const parts: string[] = []
  if (row.playerCount > 0) parts.push(`${row.playerCount} 人`)
  if (row.difficulty) parts.push(row.difficulty)
  // 「其他」（5 人本）不计入统计，这句必须说，否则用户以为是 bug
  if (row.scale === 'other') parts.push('不计入统计')
  return parts.join(' · ')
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

/** 「其他」（5 人本）会被排除在统计外，用警示色提醒一句，别让用户以为是 bug */
function isOtherScale(row: LedgerRowData): boolean {
  return row.scale === 'other'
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
</script>

<template>
  <PageShell
    title="账本"
    description="每场副本一条记录：日期、角色、副本、收入、支出、净额，以及这笔账是自动识别还是手动补记的。"
    requirement="FR-03-2 / FR-03-3 / FR-03-4 / FR-04"
  >
    <div class="ledger">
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

        <el-tooltip content="人工补记一场：忘了开工具也能入账" placement="top">
          <span>
            <el-button
              size="small"
              type="primary"
              :disabled="showMock"
              data-testid="manual-button"
              @click="manualOpen = true"
            >
              记一笔
            </el-button>
          </span>
        </el-tooltip>
      </div>

      <div class="stats">
        <div class="stat">
          <span class="stat-label">场次</span>
          <span class="stat-value">{{ view.aggregates.count }}</span>
        </div>
        <div class="stat">
          <span class="stat-label">总收入</span>
          <span class="stat-value income">
            <GoldText :value="view.aggregates.incomeTotal" />
          </span>
        </div>
        <div class="stat">
          <span class="stat-label">总支出</span>
          <span class="stat-value expense">
            <GoldText :value="view.aggregates.expenseTotal" />
          </span>
        </div>
        <div class="stat">
          <span class="stat-label">总净额</span>
          <span class="stat-value" :class="view.aggregates.netTotal >= 0 ? 'income' : 'expense'">
            <GoldText :value="view.aggregates.netTotal" show-plus />
          </span>
        </div>
        <div class="stat-note">合计与下方列表一致，含已排除场次</div>
      </div>

      <el-table
        v-if="rows.length > 0 || loading"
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
                <div
                  v-for="(item, index) in expenseItems(row.id)"
                  :key="index"
                  class="expense-item"
                >
                  <GoldText class="expense-amount" :value="item.amount" />
                  <span class="expense-sep">·</span>
                  <span class="expense-name">{{ item.label }}</span>
                </div>
                <p v-if="expenseItems(row.id).length === 0" class="expense-empty">
                  这一场没有支出
                </p>
              </template>
              <p v-else class="expense-empty">正在读明细…</p>
            </div>
          </template>
        </el-table-column>

        <!-- 列序按「哪天 → 谁 → 打了什么 → 多少钱 → 钱怎么来的」走 -->
        <el-table-column prop="endedAt" label="日期" width="84" sortable="custom">
          <template #default="{ row }">
            <div class="date-cell">
              <span class="date-main mono">{{ dateOf(row) }}</span>
              <span class="date-sub mono">{{ timeOf(row) }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column prop="character" label="角色" min-width="180" sortable="custom">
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

        <el-table-column prop="dungeon" label="副本" min-width="190" sortable="custom">
          <template #default="{ row }">
            <div class="dungeon">
              <span class="dungeon-name" :title="row.dungeon">{{ row.dungeon }}</span>
            </div>
            <span
              v-if="teamLine(row)"
              class="dungeon-sub"
              :class="{ 'is-other': isOtherScale(row) }"
            >
              {{ teamLine(row) }}
            </span>
          </template>
        </el-table-column>

        <el-table-column prop="income" label="个人收入" width="126" align="right" sortable="custom">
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
          width="126"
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
      </el-table>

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
  gap: 12px;
  /* 撑满 PageShell 的内容区：高度确定，下面的表格才有东西可收缩 */
  flex: 1;
  min-height: 0;
}

.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 40px 24px 56px;
  /* 外层 PageShell 已经是白卡片，这里不再套第二层边框 */
  border: none;
  border-radius: 10px;
  background: transparent;
  text-align: center;
}

.empty-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.empty-desc {
  margin: 0 0 14px;
  max-width: 420px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.empty-steps {
  margin: 0 0 18px;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  text-align: left;
}

.empty-step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.step-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  border-radius: 50%;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: 11px;
  font-weight: 600;
  flex: none;
}

.step-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.step-title {
  font-size: 13px;
  color: var(--el-text-color-primary);
}

.step-desc {
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
}

.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 8px;
}

.filter {
  width: 140px;
}

.range {
  width: 226px;
}

.spacer {
  flex: 1;
}

.stats {
  display: flex;
  align-items: center;
  gap: 12px;
}

.stat {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}

.stat-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.stat-value {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.2px;
}

.stat-note {
  flex: none;
  max-width: 96px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--el-text-color-placeholder);
}

.table {
  flex: 1;
  min-height: 0;
}

/* 行悬停只改背景，且给一个很短的过渡，扫列表时不闪 */
.table :deep(.el-table__row) {
  transition: background-color 120ms ease;
}

/* 表头退成说明文字：不给底色、不加粗，视线第一眼落在数字上 */
.table :deep(th.el-table__cell) {
  padding: 10px 0;
  font-size: 12px;
  font-weight: 400;
  letter-spacing: 0.2px;
  color: var(--el-text-color-secondary);
  background: transparent;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

/* 行高是本轮的核心：单元格上下各 14px，行距撑开后标签就可以少一半 */
.table :deep(td.el-table__cell) {
  padding: 14px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.table :deep(.el-table__body tr:hover > td.el-table__cell) {
  background-color: var(--el-fill-color-light);
}

.table :deep(.el-table__footer .cell) {
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-regular);
}

.mono {
  font-variant-numeric: tabular-nums;
}

/* 门派文字列已删：心法图标本身就是门派标识，再写一遍门派名是重复信息。
   图标现在承担「第一眼的门派识别」，从 26px 提到 30px。 */
.character {
  display: flex;
  align-items: center;
  gap: 10px;
}

.xinfa-icon {
  width: 30px;
  height: 30px;
  border-radius: 6px;
  flex: none;
  /* 原图 48px，缩小后加一圈内描边，浅色背景下轮廓不糊 */
  box-shadow: inset 0 0 0 1px var(--el-border-color-lighter);
}

.xinfa-fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 600;
  color: #fff;
  flex: none;
}

.character-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.3;
  min-width: 0;
  overflow: hidden;
}

.character-name {
  font-size: 13px;
  color: var(--el-text-color-primary);
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

/* 「已排除」「手记」这种一句话说明：只占名字后面一点点位置，不另起一列 */
.mini-tag {
  flex: none;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 10px;
  line-height: 1.5;
  font-weight: 500;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-light);
}

.mini-tag.danger {
  color: var(--el-color-danger);
  background: var(--el-color-danger-light-9);
}

.character-sub {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  /* 区服 + 心法 + 时间拼一行，宁可省略也不要折成两行把行高撑歪 */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 日期两行：上面是哪天，下面是几点结束。列表扫起来先看天，再对时刻 */
.date-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.3;
}

.date-main {
  font-size: 13px;
  color: var(--el-text-color-primary);
}

.date-sub {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

/* 来源列：细边小标签，不做实心胶囊——实心灰块在白底表格里像一块污渍，
   描边能表达"这是个标签"又不抢金额的注意力 */
.source-tag {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 5px;
  font-size: 11px;
  line-height: 17px;
  white-space: nowrap;
  color: var(--el-text-color-secondary);
}

/* 手记的那条是自己补的，边和字换成暖色，扫一眼能分辨 */
.source-tag.is-manual {
  border-color: var(--el-color-warning-light-5);
  color: var(--el-color-warning-dark-2);
}

.dim {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.dungeon {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

/* 副本名不折行：折了会把下面的规格文字顶到第三行，整列行高全歪 */
.dungeon-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--el-text-color-primary);
}

.dungeon-sub {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

/* 「其他」（5 人本）会被排除在统计外，用警示色提醒一句，别让用户以为是 bug */
.dungeon-sub.is-other {
  color: var(--el-color-warning);
}

/* 没有支出就没有可展开的内容，箭头藏起来，省得白点一次 */
.table :deep(.row-no-expand .el-table__expand-icon) {
  visibility: hidden;
}

.expense-link {
  color: inherit;
  cursor: pointer;
  border-bottom: 1px dashed transparent;
  line-height: 1.4;
  transition: border-color 120ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .expense-link:hover {
    border-bottom-color: var(--el-border-color);
  }
}

/* 金额是这张表的主角：字号和字重都往上抬，行距换来的空间花在这里；
   带上金砖/元宝图标后 17px 会撑破两段式的行，压到 15px 靠字重顶住分量 */
.cell-money {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  width: 100%;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.2px;
  /* 给绝对定位的铅笔让开位置，否则悬停时会盖住最后一位数字 */
  padding-right: 16px;
}

.cell-money .money-in {
  color: var(--el-color-success);
}

.cell-money .money-out {
  color: var(--el-text-color-primary);
}

/* 0 元不该和真金白银一样重：压成常规字重和灰字，扫列表时自动跳过 */
.cell-money .dim {
  font-weight: 500;
  color: var(--el-text-color-placeholder);
}

/* 铅笔常驻但压得很淡：全透明会让用户永远发现不了这里能改。
   绝对定位是为了不占列宽——金额列加宽 12px 就够把行尾的操作按钮挤出屏幕。 */
.pencil {
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  flex: none;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
  cursor: pointer;
  opacity: 0.4;
  transition:
    opacity 120ms ease,
    color 120ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .table :deep(.el-table__row:hover) .pencil {
    opacity: 1;
  }
}

.pencil:hover {
  color: var(--el-color-primary);
}

.cell-editor :deep(.el-input__wrapper) {
  padding: 0 6px;
}

.cell-editor :deep(.el-input__inner) {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.expense-detail {
  display: flex;
  flex-direction: column;
  gap: 3px;
  /* 选择列 36 + 展开列 26，让明细与上方内容左对齐 */
  padding: 6px 12px 8px 62px;
  background: var(--el-fill-color-lighter);
}

.expense-item {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.expense-amount {
  min-width: 62px;
  text-align: right;
  font-weight: 600;
  color: var(--el-color-danger);
}

.expense-sep {
  color: var(--el-text-color-secondary);
}

.expense-empty {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.income {
  color: var(--el-color-success);
}

.expense {
  color: var(--el-color-danger);
}

.dim {
  color: var(--el-text-color-secondary);
}

.source {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  line-height: 1.2;
}

/* 状态用胶囊表达，替代「图标 + 文字」：一眼分得出自动/手动，占位还更小 */
.source-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 1.4;
  white-space: nowrap;
}

.source-pill.auto {
  color: var(--el-color-success);
  background: var(--el-color-success-light-9);
}

.source-pill.manual {
  color: var(--el-color-warning);
  background: var(--el-color-warning-light-9);
}

.excluded-tag {
  font-size: 11px;
  color: var(--el-color-danger);
  opacity: 0.85;
}

/* 已排除的场次整行压暗：一列标签不够醒目，扫列表时容易漏 */
.table :deep(.is-excluded) {
  opacity: 0.55;
}

/* 净额是收入减支出的结果，不该和收入抢绿色：正向用常规字色、字号略小，只有亏了才报警 */
.net {
  font-size: 14px;
  font-weight: 500;
}

.net.positive {
  color: var(--el-text-color-regular);
}

.net.negative {
  color: var(--el-color-danger);
}

.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
}

.pager-note {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
