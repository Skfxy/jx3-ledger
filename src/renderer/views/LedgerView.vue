<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { LedgerRowData } from '@shared/types'
import PageShell from '@renderer/components/PageShell.vue'
import SplitRaidDialog from '@renderer/components/SplitRaidDialog.vue'
import RecentEditsDialog from '@renderer/components/RecentEditsDialog.vue'
import { useAppStore } from '@renderer/stores/app'
import { MOCK_ROWS } from '@renderer/mocks/ledger-mock'
import type { LedgerRow } from '@renderer/mocks/ledger-mock'
import { schoolOfXinfa, xinfaVisual } from '@renderer/utils/xinfa-icons'

const appStore = useAppStore()
const router = useRouter()

/**
 * 示例数据只在「开发模式 + 库里一场都没有」时自动顶上，
 * 打包给测试者时账本必须是空的，否则对方会以为"这软件自己记了账"。开发态仍可用按钮切回来。
 */
const isDev = import.meta.env.DEV
const showMock = ref(false)
const loading = ref(true)
const realRows = ref<LedgerRow[]>([])
const keyword = ref('')
const characterFilter = ref('')
const sourceFilter = ref<'' | LedgerRow['source']>('')

/** 多选：合并要恰好两行，选中态放这里，表头根据它算按钮是否可用 */
const selection = ref<LedgerRow[]>([])

/** 复选框那列是 mock 之外的东西，示例态下动手会打空，所以整块编辑能力在示例态关闭 */
const canEdit = computed(() => !showMock.value)

const splitOpen = ref(false)
const splitTarget = ref<LedgerRow | null>(null)
const editsOpen = ref(false)

let unsubscribe: (() => void) | null = null

/** 库里的一行 → 列表行；门派由心法反查，数据层不重复存 */
function toRow(row: LedgerRowData): LedgerRow {
  return {
    id: row.id,
    character: row.character,
    server: row.server,
    xinfa: row.xinfa,
    school: schoolOfXinfa(row.xinfa),
    dungeon: row.dungeon,
    difficulty: row.difficulty || '—',
    playerCount: row.playerCount,
    income: row.income,
    expense: row.expense,
    net: row.net,
    startedAt: row.startedAt,
    status: row.status,
    source: row.source
  }
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const rows = await window.electronAPI.ledger.list()
    realRows.value = rows.map(toRow)
    if (realRows.value.length === 0 && isDev) showMock.value = true
    if (realRows.value.length > 0) showMock.value = false
  } catch (error) {
    console.error('[ledger] 读取账本失败:', error)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
  // 主进程导入完成（监听触发或启动补偿）后会推一次，这里只负责重新拉
  unsubscribe = window.electronAPI.ledger.onChanged(() => {
    void load()
  })
})

onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
})

/** 当前显示的数据集：示例态看 mock，正常态看库 */
const baseRows = computed<LedgerRow[]>(() => (showMock.value ? MOCK_ROWS : realRows.value))

const characters = computed(() => Array.from(new Set(baseRows.value.map((row) => row.character))))

const rows = computed(() =>
  baseRows.value.filter((row) => {
    if (characterFilter.value && row.character !== characterFilter.value) return false
    if (sourceFilter.value && row.source !== sourceFilter.value) return false
    if (keyword.value) {
      const text = `${row.character}${row.dungeon}${row.difficulty}${row.server}`
      if (!text.includes(keyword.value.trim())) return false
    }
    return true
  })
)

/**
 * 顶部四个指标只算"还算数"的场次。已排除的是重复场，明细虽然还在库里，
 * 但把它算进总收入会让人以为多打了一场。
 */
const totals = computed(() =>
  rows.value.reduce(
    (acc, row) => {
      if (row.status === 'excluded') return acc
      return {
        count: acc.count + 1,
        income: acc.income + row.income,
        expense: acc.expense + row.expense,
        net: acc.net + row.net
      }
    },
    { count: 0, income: 0, expense: 0, net: 0 }
  )
)

/** 万以上折成"万"，否则按千分位；金团金额动辄上万，直接铺满数字反而不好读 */
function gold(value: number): string {
  if (Math.abs(value) >= 10000) {
    const wan = value / 10000
    return `${wan.toFixed(wan % 1 === 0 ? 0 : 1)} 万`
  }
  return value.toLocaleString('zh-CN')
}

function signed(value: number): string {
  if (value > 0) return `+${gold(value)}`
  return gold(value)
}

/**
 * 主标记看来源：这条账是怎么来的。
 * 状态（草稿/已确认/已排除）不占一列——自动记录的账默认就算数，
 * 唯一需要拦一眼的是"已排除"，用一个灰色标签表达即可。
 */
function sourceText(row: LedgerRow): string {
  return row.source === 'auto' ? '自动记账' : '手动记账'
}

function sourceIcon(row: LedgerRow): string {
  return row.source === 'auto' ? 'MagicStick' : 'EditPen'
}

function rowClass(payload: { row: LedgerRow }): string {
  return payload.row.status === 'excluded' ? 'is-excluded' : ''
}

/** 已排除的场次不该再参与合并，复选框直接不给勾 */
function selectableRow(row: LedgerRow): boolean {
  return row.status !== 'excluded'
}

/** 与主进程 `MERGE_WINDOW_MS` 保持一致：前端先拦一次，省得用户点完才被拒 */
const MERGE_WINDOW_MS = 2 * 60 * 60 * 1000

/** 合并前置条件的前端版本：只用来决定按钮亮不亮，真正的判定在库里 */
const mergeProblem = computed<string | null>(() => {
  if (!canEdit.value) return '示例数据不支持改账'
  if (selection.value.length !== 2) return '选两场才能合并'
  const [a, b] = selection.value
  if (a.status !== 'draft' || b.status !== 'draft') return '只有草稿状态的场次能合并'
  if (a.character !== b.character) return '两场不是同一个角色'
  if (a.dungeon !== b.dungeon) return '两场不是同一个副本'
  const gap = Math.abs(dayjs(a.startedAt).valueOf() - dayjs(b.startedAt).valueOf())
  if (Number.isNaN(gap) || gap > MERGE_WINDOW_MS) return '两场开始时间相差超过 2 小时'
  return null
})

const canMerge = computed(() => mergeProblem.value === null)

function onSelectionChange(picked: LedgerRow[]): void {
  selection.value = picked
}

/** 保留开始更早的那条（同时间取 id 小的）：同一场副本，先开打的那份更像原始记录 */
async function mergeSelected(): Promise<void> {
  if (selection.value.length !== 2) return
  const [a, b] = selection.value
  const keep = dayjs(a.startedAt).valueOf() <= dayjs(b.startedAt).valueOf() ? a : b
  const merge = keep === a ? b : a

  try {
    await ElMessageBox.confirm(
      `把「${merge.character} · ${dayjs(merge.startedAt).format('MM-DD HH:mm')}」并入「${dayjs(
        keep.startedAt
      ).format('MM-DD HH:mm')}」这条？明细会合到一起，被并入的那条标成已排除。`,
      '合并两场',
      { confirmButtonText: '合并', cancelButtonText: '算了' }
    )
  } catch {
    return
  }

  try {
    const result = await window.electronAPI.ledger.merge(keep.id, merge.id)
    if (!result.ok) {
      ElMessage.error(result.reason)
      return
    }
    ElMessage.success(`已并入场次 #${result.raidId}`)
    selection.value = []
    await load()
  } catch (error) {
    console.error('[ledger] 合并失败:', error)
    ElMessage.error('合并失败，详情见日志')
  }
}

function openSplit(row: LedgerRow): void {
  splitTarget.value = row
  splitOpen.value = true
}

const splitLabel = computed(() => {
  const row = splitTarget.value
  if (!row) return ''
  return `${row.character} · ${row.dungeon}`
})

/** 心法图标：收录了就显示官方图标，没收录退回门派色圆点 */
function visualOf(row: LedgerRow): ReturnType<typeof xinfaVisual> {
  return xinfaVisual(row.xinfa)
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
    description="每场副本一条记录：角色、心法、副本、收入、花费、净额、日期。支持筛选、手动修正与手动追加。"
    requirement="FR-03-2 / FR-03-3 / FR-03-4 / FR-04"
  >
    <div v-if="showMock" class="ledger">
      <div class="toolbar">
        <el-input
          v-model="keyword"
          class="search"
          size="small"
          placeholder="搜角色 / 副本 / 区服"
          clearable
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>

        <el-select v-model="characterFilter" class="filter" size="small" placeholder="全部角色" clearable>
          <el-option v-for="name in characters" :key="name" :label="name" :value="name" />
        </el-select>

        <el-select v-model="sourceFilter" class="filter" size="small" placeholder="全部来源" clearable>
          <el-option label="自动记账" value="auto" />
          <el-option label="手动记账" value="manual" />
        </el-select>

        <span v-if="selection.length > 0" class="selection-note">已选 {{ selection.length }} 场</span>

        <el-tooltip :content="mergeProblem ?? '把这两场并成一条'" placement="top">
          <span>
            <el-button
              size="small"
              type="primary"
              plain
              :disabled="!canMerge"
              data-testid="merge-button"
              @click="mergeSelected"
            >
              合并
            </el-button>
          </span>
        </el-tooltip>

        <el-button size="small" :disabled="!canEdit" @click="editsOpen = true">最近改账</el-button>

        <div class="spacer" />

        <el-tag size="small" type="warning" effect="plain">示例数据</el-tag>
        <el-button size="small" link type="info" @click="showMock = false">看空态</el-button>
      </div>

      <div class="stats">
        <div class="stat">
          <span class="stat-label">场次</span>
          <span class="stat-value">{{ totals.count }}</span>
        </div>
        <div class="stat">
          <span class="stat-label">总收入</span>
          <span class="stat-value income">{{ gold(totals.income) }}</span>
        </div>
        <div class="stat">
          <span class="stat-label">总支出</span>
          <span class="stat-value expense">{{ gold(totals.expense) }}</span>
        </div>
        <div class="stat">
          <span class="stat-label">总净额</span>
          <span class="stat-value" :class="totals.net >= 0 ? 'income' : 'expense'">
            {{ signed(totals.net) }}
          </span>
        </div>
      </div>

      <el-table
        :data="rows"
        row-key="id"
        stripe
        size="small"
        class="table"
        :row-class-name="rowClass"
        @selection-change="onSelectionChange"
      >
        <el-table-column type="selection" width="36" :selectable="selectableRow" />

        <el-table-column label="时间" width="96">
          <template #default="{ row }">
            <span class="mono">{{ dayjs(row.startedAt).format('MM-DD HH:mm') }}</span>
          </template>
        </el-table-column>

        <el-table-column label="角色" min-width="156">
          <template #default="{ row }">
            <div class="character">
              <img
                v-if="visualOf(row).url"
                class="xinfa-icon"
                :src="visualOf(row).url!"
                :alt="row.xinfa"
                :title="`${row.school} · ${row.xinfa}`"
              />
              <span
                v-else
                class="school-dot"
                :style="{ backgroundColor: visualOf(row).color }"
                :title="`${row.school} · ${row.xinfa}`"
              >
                {{ visualOf(row).short }}
              </span>
              <div class="character-text">
                <span class="character-name">{{ row.character }}</span>
                <span class="character-sub">{{ row.server }} · {{ row.xinfa }}</span>
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="副本" min-width="128">
          <template #default="{ row }">
            <div class="dungeon">
              <span>{{ row.dungeon }}</span>
              <el-tag v-if="row.difficulty !== '—'" size="small" effect="plain" class="difficulty">
                {{ row.difficulty }}
              </el-tag>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="人数" width="64" align="center">
          <template #default="{ row }">
            <span class="mono dim">{{ row.playerCount }}</span>
          </template>
        </el-table-column>

        <el-table-column label="收入" width="92" align="right">
          <template #default="{ row }">
            <span class="mono">{{ gold(row.income) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="支出" width="92" align="right">
          <template #default="{ row }">
            <span class="mono dim">{{ gold(row.expense) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="净额" width="100" align="right">
          <template #default="{ row }">
            <span class="mono net" :class="row.net > 0 ? 'income' : row.net < 0 ? 'expense' : 'dim'">
              {{ signed(row.net) }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="来源" width="104" align="center">
          <template #default="{ row }">
            <div class="source">
              <span class="source-main">
                <el-icon class="source-icon" :class="row.source">
                  <component :is="sourceIcon(row)" />
                </el-icon>
                {{ sourceText(row) }}
              </span>
              <span v-if="row.status === 'excluded'" class="excluded-tag">已排除</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="" width="72" align="center">
          <template #default="{ row }">
            <el-tooltip content="拆出明细成新场次" placement="top">
              <span>
                <el-button
                  link
                  size="small"
                  :disabled="!canEdit || row.status === 'excluded'"
                  data-testid="split-button"
                  @click="openSplit(row)"
                >
                  <el-icon><Scissor /></el-icon>
                </el-button>
              </span>
            </el-tooltip>
            <el-tooltip content="查看详情" placement="top">
              <el-button link size="small"><el-icon><View /></el-icon></el-button>
            </el-tooltip>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <template v-else>
      <!-- 空态就是新手引导：别让人对着一个空表格猜下一步干什么 -->
      <div class="empty">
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
        <el-button v-if="isDev && realRows.length === 0" link type="info" @click="showMock = true">
          看示例数据
        </el-button>
      </div>
    </template>
  </PageShell>

  <SplitRaidDialog
    v-model="splitOpen"
    :raid-id="splitTarget?.id ?? null"
    :raid-label="splitLabel"
    @done="load"
  />

  <RecentEditsDialog v-model="editsOpen" @done="load" />
</template>

<style scoped>
.ledger {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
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
  gap: 8px;
}

.search {
  width: 220px;
}

.filter {
  width: 128px;
}

.spacer {
  flex: 1;
}

.stats {
  display: flex;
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

.table {
  flex: 1;
  min-height: 0;
}

/* 行悬停只改背景，且给一个很短的过渡，扫列表时不闪 */
.table :deep(.el-table__row) {
  transition: background-color 120ms ease;
}

.table :deep(th.el-table__cell) {
  font-weight: 600;
  background: var(--el-fill-color-lighter);
}

.mono {
  font-variant-numeric: tabular-nums;
}

.character {
  display: flex;
  align-items: center;
  gap: 8px;
}

.xinfa-icon {
  width: 26px;
  height: 26px;
  border-radius: 5px;
  flex: none;
  /* 原图 48px，缩到 26px 后加一圈内描边，浅色背景下轮廓不糊 */
  box-shadow: inset 0 0 0 1px var(--el-border-color-lighter);
}

.school-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  font-size: 11px;
  font-weight: 600;
  color: #fff;
  flex: none;
}

.character-text {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.character-name {
  font-size: 13px;
}

.character-sub {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.dungeon {
  display: flex;
  align-items: center;
  gap: 6px;
}

.difficulty {
  transform: scale(0.9);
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
  gap: 2px;
  line-height: 1.2;
}

.source-main {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--el-text-color-regular);
}

.source-icon {
  font-size: 14px;
}

.source-icon.auto {
  color: var(--el-color-primary);
}

.source-icon.manual {
  color: var(--el-color-warning);
}

.excluded-tag {
  font-size: 11px;
  color: var(--el-color-danger);
  opacity: 0.85;
}

.selection-note {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

/* 已排除的场次整行压暗：一列标签不够醒目，扫列表时容易漏 */
.table :deep(.is-excluded) {
  opacity: 0.55;
}

.net {
  font-weight: 600;
}
</style>

