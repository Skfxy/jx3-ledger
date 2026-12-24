<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { CharacterRow, PendingCharacter } from '@shared/types'
import { useAppStore } from '@renderer/stores/app'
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
const appStore = useAppStore()
const rows = ref<CharacterRow[]>([])
const loading = ref(false)

/** 待确认心法的角色；本会话点过「稍后再说」就不再自动弹 */
const pending = ref<PendingCharacter[]>([])
const pickerOpen = ref(false)
const savingId = ref<number | null>(null)
const savingGoldId = ref<number | null>(null)
const deletingId = ref<number | null>(null)

const totals = computed(() => {
  const raidCount = rows.value.reduce((sum, row) => sum + row.raidCount, 0)
  const net = rows.value.reduce((sum, row) => sum + row.netTotal, 0)
  const goldRows = rows.value.filter((row) => row.goldIncluded)
  const gold = goldRows.reduce((sum, row) => sum + row.gold, 0)
  return { characters: rows.value.length, raidCount, net, gold, goldCount: goldRows.length }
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

/** 金币大数按「砖 + 金」展示（1 砖 = 10000 金） */
function formatGold(value: number): string {
  const goldValue = Math.max(0, Math.round(value))
  if (goldValue === 0) return '0 金'
  const brick = Math.floor(goldValue / 10000)
  const rest = goldValue % 10000
  if (brick <= 0) return `${rest.toLocaleString('zh-CN')} 金`
  return rest > 0
    ? `${brick.toLocaleString('zh-CN')}砖 ${rest.toLocaleString('zh-CN')}金`
    : `${brick.toLocaleString('zh-CN')}砖`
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

/** 更新背包金币：仅 0 ~ 10 亿整数，失败重新加载恢复真实值 */
async function changeGold(row: CharacterRow, value: number | undefined): Promise<void> {
  if (savingGoldId.value !== null) return
  const gold = Number(value ?? 0)
  if (!Number.isInteger(gold) || gold < 0 || gold > 1_000_000_000) {
    ElMessage.error('金币需为 0 ~ 1,000,000,000 的整数')
    await load()
    return
  }
  if (gold === row.gold) return
  savingGoldId.value = row.id
  try {
    const result = await window.electronAPI.character.setGold(row.id, gold)
    if (!result.ok) {
      ElMessage.error(
        result.reason === 'invalid-gold' ? '金币需为 0 ~ 1,000,000,000 的整数' : '角色不存在，可能已被删除'
      )
      await load()
      return
    }
    await load()
    ElMessage.success(`${row.name} 的背包金币已更新为 ${formatGold(gold)}`)
  } catch (error) {
    console.error('[characters] 写金币失败', error)
    ElMessage.error('保存失败，详情见日志')
    await load()
  } finally {
    savingGoldId.value = null
  }
}

/** 切换角色是否计入背包金币合计 */
async function changeGoldIncluded(row: CharacterRow, included: boolean): Promise<void> {
  if (savingGoldId.value !== null) return
  if (included === row.goldIncluded) return
  savingGoldId.value = row.id
  try {
    const result = await window.electronAPI.character.setGoldIncluded(row.id, included)
    if (!result.ok) {
      ElMessage.error('角色不存在，可能已被删除')
    }
    await load()
  } catch (error) {
    console.error('[characters] 写金币合计开关失败', error)
    ElMessage.error('保存失败，详情见日志')
    await load()
  } finally {
    savingGoldId.value = null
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

/** 删除角色：名下有账目时明确提示级联删除，不可撤销 */
async function removeCharacter(row: CharacterRow): Promise<void> {
  if (deletingId.value !== null) return
  const onlineGuid = appStore.currentRole?.guid
  const online = Boolean(
    onlineGuid &&
      row.roleDir &&
      (row.roleDir === onlineGuid || row.roleDir.startsWith(`${onlineGuid}@`))
  )
  const lines = [`${row.name} · ${row.server}`, `名下账目：${row.raidCount} 条`]
  if (row.raidCount > 0) {
    lines.push(`删除角色会同时删除这 ${row.raidCount} 条账目及明细，删除后无法恢复。`)
  } else {
    lines.push('删除后无法恢复。')
  }
  if (online) lines.push('该角色当前在线，下次检测到登录时可能重新建立空档案。')

  try {
    await ElMessageBox.confirm(lines.join('\n'), '删除这个角色？', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }

  deletingId.value = row.id
  try {
    const result = await window.electronAPI.character.delete(row.id)
    if (!result.ok) {
      ElMessage.error(result.reason ?? '删除角色失败')
      return
    }
    const deletedRaids = result.deletedRaids ?? row.raidCount
    ElMessage.success(
      deletedRaids > 0 ? `已删除角色 ${row.name} 及 ${deletedRaids} 条账目` : `已删除角色 ${row.name}`
    )
    pending.value = pending.value.filter((item) => item.id !== row.id)
    await load()
  } catch (error) {
    console.error('[characters] 删除角色失败:', error)
    ElMessage.error('删除失败，详情见日志')
  } finally {
    deletingId.value = null
  }
}

/** 点一行去账本，并把筛选条件带过去 */
function openLedger(row: CharacterRow): void {
  if (deletingId.value !== null) return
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
      <div class="stat-card stat-card-gold">
        <span class="label">背包金币合计</span>
        <strong>{{ formatGold(totals.gold) }}</strong>
        <span class="stat-hint">{{ totals.goldCount }} / {{ rows.length }} 个角色计入</span>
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
      <el-table-column label="背包金币" width="150" align="right">
        <template #default="{ row }">
          <el-input-number
            class="gold-input"
            :model-value="row.gold"
            :min="0"
            :max="1000000000"
            :step="1000"
            :precision="0"
            :controls="false"
            size="small"
            :disabled="savingGoldId === row.id"
            :title="
              row.goldUpdatedAt
                ? `更新于 ${new Date(row.goldUpdatedAt).toLocaleString('zh-CN')}（自动读取自游戏，可手动修正）`
                : '尚未记录，可直接输入背包现有金币'
            "
            data-testid="gold-input"
            @click.stop
            @change="(value: number | undefined) => changeGold(row, value)"
          />
        </template>
      </el-table-column>
      <el-table-column label="计入合计" width="88" align="center">
        <template #default="{ row }">
          <el-switch
            :model-value="row.goldIncluded"
            :loading="savingGoldId === row.id"
            data-testid="gold-included-switch"
            @click.stop
            @change="(value: boolean | string | number) => changeGoldIncluded(row, value === true)"
          />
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
      <el-table-column label="操作" width="76" align="center" fixed="right">
        <template #default="{ row }">
          <el-button
            link
            type="danger"
            size="small"
            :loading="deletingId === row.id"
            data-testid="character-delete"
            @click.stop="removeCharacter(row)"
          >
            删除
          </el-button>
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
  grid-template-columns: repeat(4, minmax(0, 1fr));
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

.stat-card-gold strong {
  color: #b8860b;
}

.stat-card .stat-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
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

.gold-input {
  width: 100%;
}

.gold-input :deep(.el-input__inner) {
  text-align: right;
  font-variant-numeric: tabular-nums;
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
