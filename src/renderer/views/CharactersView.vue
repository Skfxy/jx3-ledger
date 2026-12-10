<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { CharacterRow } from '@shared/types'
import PageShell from '@renderer/components/PageShell.vue'

/**
 * 角色页。
 *
 * 只回答一件事：我这些角色，各打了多少场、赚了多少。
 * 心法来自 `characters.school`，E02-S6 之前一律为空，所以必须显示「未识别」而不是留白，
 * 否则用户会以为这一列坏了。
 */

const router = useRouter()
const rows = ref<CharacterRow[]>([])
const loading = ref(false)

const totals = computed(() => {
  const raidCount = rows.value.reduce((sum, row) => sum + row.raidCount, 0)
  const net = rows.value.reduce((sum, row) => sum + row.netTotal, 0)
  return { characters: rows.value.length, raidCount, net }
})

function money(value: number): string {
  return Math.round(value).toLocaleString('zh-CN')
}

function shortTime(iso: string | null): string {
  if (!iso) return '—'
  return iso.slice(0, 16).replace('T', ' ')
}

async function load(): Promise<void> {
  loading.value = true
  try {
    rows.value = await window.electronAPI.character.list()
  } catch (error) {
    console.error('[characters] 读取失败', error)
    ElMessage.error('读取角色失败，详情见日志')
  } finally {
    loading.value = false
  }
}

/** 点一行去账本，并把筛选条件带过去 */
function openLedger(row: CharacterRow): void {
  router.push({ name: 'ledger', query: { character: row.name } })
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
    title="角色"
    description="每个角色打了多少场、赚了多少。点一行可直接跳到账本，并按这个角色筛好。"
    requirement="FR-02"
  >
    <div class="stat-row">
      <div class="stat-card">
        <span class="label">角色</span>
        <strong>{{ totals.characters }}</strong>
      </div>
      <div class="stat-card">
        <span class="label">计入统计的场次</span>
        <strong>{{ totals.raidCount }}</strong>
      </div>
      <div class="stat-card">
        <span class="label">累计净收益</span>
        <strong :class="totals.net >= 0 ? 'gain' : 'loss'">{{ money(totals.net) }}</strong>
      </div>
    </div>

    <el-table
      v-loading="loading"
      :data="rows"
      class="table"
      row-class-name="clickable"
      @row-click="openLedger"
    >
      <el-table-column label="角色" min-width="150">
        <template #default="{ row }">
          <span class="name">{{ row.name }}</span>
          <el-tag v-if="!row.schoolConfirmed" size="small" type="info" effect="plain" class="tag">
            心法未确认
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="server" label="区服" width="120" />
      <el-table-column label="心法" width="120">
        <template #default="{ row }">{{ row.school || '未识别' }}</template>
      </el-table-column>
      <el-table-column prop="raidCount" label="场次" width="80" align="right" />
      <el-table-column label="收入" width="110" align="right">
        <template #default="{ row }">{{ money(row.incomeTotal) }}</template>
      </el-table-column>
      <el-table-column label="支出" width="110" align="right">
        <template #default="{ row }">{{ money(row.expenseTotal) }}</template>
      </el-table-column>
      <el-table-column label="净收益" width="110" align="right">
        <template #default="{ row }">
          <span :class="row.netTotal >= 0 ? 'gain' : 'loss'">{{ money(row.netTotal) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="最近一场" min-width="190">
        <template #default="{ row }">
          <div class="last-time">{{ shortTime(row.lastRaidAt) }}</div>
          <div class="last-dungeon">{{ row.lastDungeon || '—' }}</div>
        </template>
      </el-table-column>

      <template #empty>
        <el-empty
          description="还没有角色档案。配置游戏目录、导入过一次账本之后，角色会自己出现在这里。"
          :image-size="96"
        />
      </template>
    </el-table>
  </PageShell>
</template>

<style scoped>
.stat-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 16px;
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

.table {
  flex: 1;
  min-height: 0;
}

.table :deep(.clickable) {
  cursor: pointer;
}

.name {
  font-weight: 500;
}

.tag {
  margin-left: 8px;
}

.last-time {
  font-variant-numeric: tabular-nums;
}

.last-dungeon {
  margin-top: 2px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gain {
  color: var(--el-color-success);
}

.loss {
  color: var(--el-color-danger);
}
</style>
