<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import type { LedgerRowData } from '@shared/types'
import PageShell from '@renderer/components/PageShell.vue'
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
const statusFilter = ref<'' | LedgerRow['status']>('')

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
    if (statusFilter.value && row.status !== statusFilter.value) return false
    if (keyword.value) {
      const text = `${row.character}${row.dungeon}${row.difficulty}${row.server}`
      if (!text.includes(keyword.value.trim())) return false
    }
    return true
  })
)

const totals = computed(() =>
  rows.value.reduce(
    (acc, row) => ({
      count: acc.count + 1,
      income: acc.income + row.income,
      expense: acc.expense + row.expense,
      net: acc.net + row.net
    }),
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

const STATUS_TEXT: Record<LedgerRow['status'], { label: string; type: 'success' | 'info' | 'danger' }> = {
  confirmed: { label: '已确认', type: 'success' },
  draft: { label: '草稿', type: 'info' },
  excluded: { label: '已排除', type: 'danger' }
}

/** el-table 的插槽作用域是 any，这里收口一次，模板里就不用再断言 */
function statusOf(status: LedgerRow['status']): { label: string; type: 'success' | 'info' | 'danger' } {
  return STATUS_TEXT[status]
}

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

        <el-select v-model="statusFilter" class="filter" size="small" placeholder="全部状态" clearable>
          <el-option label="已确认" value="confirmed" />
          <el-option label="草稿" value="draft" />
          <el-option label="已排除" value="excluded" />
        </el-select>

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

      <el-table :data="rows" row-key="id" stripe size="small" class="table">
        <el-table-column label="时间" width="104">
          <template #default="{ row }">
            <span class="mono">{{ dayjs(row.startedAt).format('MM-DD HH:mm') }}</span>
          </template>
        </el-table-column>

        <el-table-column label="角色" min-width="178">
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

        <el-table-column label="副本" min-width="150">
          <template #default="{ row }">
            <div class="dungeon">
              <span>{{ row.dungeon }}</span>
              <el-tag v-if="row.difficulty !== '—'" size="small" effect="plain" class="difficulty">
                {{ row.difficulty }}
              </el-tag>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="人数" width="72" align="center">
          <template #default="{ row }">
            <span class="mono dim">{{ row.playerCount }}</span>
          </template>
        </el-table-column>

        <el-table-column label="收入" width="104" align="right">
          <template #default="{ row }">
            <span class="mono">{{ gold(row.income) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="支出" width="104" align="right">
          <template #default="{ row }">
            <span class="mono dim">{{ gold(row.expense) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="净额" width="112" align="right">
          <template #default="{ row }">
            <span class="mono net" :class="row.net > 0 ? 'income' : row.net < 0 ? 'expense' : 'dim'">
              {{ signed(row.net) }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="状态" width="92" align="center">
          <template #default="{ row }">
            <!-- 九行全是绿标签太吵，常态（已确认）只留一个小圆点 -->
            <span class="status">
              <i class="status-dot" :class="row.status" />
              {{ statusOf(row.status).label }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="来源" width="86" align="center">
          <template #default="{ row }">
            <el-tooltip :content="row.source === 'auto' ? '自动记账' : '手动记账'" placement="top">
              <el-icon class="source-icon" :class="row.source">
                <component :is="row.source === 'auto' ? 'MagicStick' : 'EditPen'" />
              </el-icon>
            </el-tooltip>
          </template>
        </el-table-column>

        <el-table-column label="" width="76" align="center">
          <template #default>
            <el-tooltip content="查看详情" placement="top">
              <el-button link size="small"><el-icon><View /></el-icon></el-button>
            </el-tooltip>
            <el-tooltip content="更多" placement="top">
              <el-button link size="small"><el-icon><MoreFilled /></el-icon></el-button>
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

.source-icon {
  font-size: 15px;
  color: var(--el-text-color-secondary);
}

.source-icon.auto {
  color: var(--el-color-primary);
}

.source-icon.manual {
  color: var(--el-color-warning);
}

.status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}

.status-dot.confirmed {
  background: var(--el-color-success);
}

.status-dot.draft {
  background: var(--el-color-info);
}

.status-dot.excluded {
  background: var(--el-color-danger);
}

.net {
  font-weight: 600;
}
</style>
