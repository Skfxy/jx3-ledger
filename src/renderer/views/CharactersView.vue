<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { CharacterRow, PendingCharacter } from '@shared/types'
import PageShell from '@renderer/components/PageShell.vue'
import SchoolPickerDialog from '@renderer/components/SchoolPickerDialog.vue'
import XinfaIcon from '@renderer/components/XinfaIcon.vue'
import XinfaLabel from '@renderer/components/XinfaLabel.vue'
import { XINFA_OPTIONS } from '@renderer/utils/xinfa-icons'
import { uiSession } from '@renderer/utils/ui-session'

/**
 * 角色页。
 *
 * 只回答一件事：我这些角色，各打了多少场、赚了多少。
 * 心法来自 `characters.school`，E02-S6 起在心法列就地可改，改完写回
 * `characters` 一处，账本与统计跟着变（它们都是 JOIN 这一列）。
 *
 * 心法按门派的下拉选项只有 30 条，但一个角色的心法属于"确认一次管很久"的信息，
 * 所以没确认过的角色会在这里被问一次，而不是每打一场问一次。
 */

const router = useRouter()
const rows = ref<CharacterRow[]>([])
const loading = ref(false)

/** 待确认心法的角色；本会话点过「稍后再说」就不再自动弹 */
const pending = ref<PendingCharacter[]>([])
const pickerOpen = ref(false)
const savingId = ref<number | null>(null)

const totals = computed(() => {
  const raidCount = rows.value.reduce((sum, row) => sum + row.raidCount, 0)
  const net = rows.value.reduce((sum, row) => sum + row.netTotal, 0)
  return { characters: rows.value.length, raidCount, net }
})

/** 按门派分组给下拉用：30 条平铺太长 */
const schoolGroups = computed(() => {
  const map = new Map<string, string[]>()
  for (const item of XINFA_OPTIONS) {
    const list = map.get(item.school) ?? []
    list.push(item.name)
    map.set(item.school, list)
  }
  return [...map.entries()].map(([school, names]) => ({ school, names }))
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

/** 拉一次待确认心法的角色；有就弹，本会话跳过过就不再弹 */
async function loadPending(): Promise<void> {
  if (uiSession.skipSchoolPrompt) return
  try {
    pending.value = await window.electronAPI.character.listPendingSchool()
  } catch (error) {
    console.error('[characters] 读待确认心法失败', error)
    return
  }
  if (pending.value.length > 0) pickerOpen.value = true
}

/** 在表格里直接改心法：改完即确认，不再追问 */
async function changeSchool(row: CharacterRow, school: string): Promise<void> {
  if (!school || savingId.value !== null) return
  savingId.value = row.id
  try {
    const result = await window.electronAPI.character.setSchool(row.id, school)
    if (!result.ok) {
      ElMessage.error(
        result.reason === 'unknown-school' ? '这个心法不在表内，请重新选' : '角色不存在，可能已被删除'
      )
      return
    }
    await load()
    pending.value = pending.value.filter((item) => item.id !== row.id)
    ElMessage.success(`${row.name} 的心法记为${school}`)
  } catch (error) {
    console.error('[characters] 写心法失败', error)
    ElMessage.error('保存失败，详情见日志')
  } finally {
    savingId.value = null
  }
}

/** 弹框里存好一个角色，把待确认列表同步掉 */
async function onPickerSaved(characterId: number): Promise<void> {
  pending.value = pending.value.filter((item) => item.id !== characterId)
  await load()
}

/** 点「稍后再说」：本次运行不再自动弹，但「未确认」标记留着 */
function onPickerDismiss(): void {
  uiSession.skipSchoolPrompt = true
}

/** 点一行去账本，并把筛选条件带过去 */
function openLedger(row: CharacterRow): void {
  router.push({ name: 'ledger', query: { character: row.name } })
}

let unsubscribe: (() => void) | null = null

onMounted(() => {
  void load()
  void loadPending()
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
        </template>
      </el-table-column>
      <el-table-column prop="server" label="区服" width="120" />
      <el-table-column label="心法" width="160">
        <template #default="{ row }">
          <el-select
            :model-value="row.school || ''"
            placeholder="未识别"
            size="small"
            class="school-select"
            :loading="savingId === row.id"
            filterable
            data-testid="school-select"
            @click.stop
            @change="(value: string) => changeSchool(row, value)"
          >
            <template #prefix>
              <XinfaIcon v-if="row.school" :name="row.school" />
            </template>
            <el-option-group v-for="group in schoolGroups" :key="group.school" :label="group.school">
              <el-option v-for="name in group.names" :key="name" :label="name" :value="name">
                <XinfaLabel :name="name" />
              </el-option>
            </el-option-group>
          </el-select>
        </template>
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

    <SchoolPickerDialog
      v-model="pickerOpen"
      :characters="pending"
      @saved="onPickerSaved"
      @dismiss="onPickerDismiss"
    />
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

/* 心法下拉常驻在列里，但不该看起来像"输入框"：去掉边框，悬停才显形。
   宽度给满整列，箭头才会落在列右缘——否则箭头孤立在文字外面一段距离，
   看起来像坏掉的图标而不是可点区域。 */
.school-select {
  width: 100%;
}

.school-select :deep(.el-select__wrapper) {
  box-shadow: none;
  background: transparent;
  padding-left: 0;
}

.school-select :deep(.el-select__wrapper:hover),
.school-select :deep(.el-select__wrapper.is-focused) {
  box-shadow: 0 0 0 1px var(--el-border-color) inset;
  padding-left: 8px;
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
