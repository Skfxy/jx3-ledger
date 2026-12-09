<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import type { RaidDetailRow } from '@shared/types'

/**
 * 拆分对话框：勾几条明细，把它们拆成一条新的草稿场次。
 *
 * 只做"选哪些走"，不在这里算钱——净额由主进程重算，界面不重复一份账。
 */
const props = defineProps<{
  modelValue: boolean
  raidId: number | null
  /** 表头提示用，如「素霏 · 25人英雄洛阳之战」 */
  raidLabel: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  done: []
}>()

const loading = ref(false)
const rows = ref<RaidDetailRow[]>([])
const selected = ref<RaidDetailRow[]>([])
const submitting = ref(false)

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value)
})

watch(
  () => [props.modelValue, props.raidId] as const,
  ([open, id]) => {
    if (!open || typeof id !== 'number') return
    void load(id)
  },
  { immediate: true }
)

async function load(raidId: number): Promise<void> {
  loading.value = true
  selected.value = []
  try {
    rows.value = await window.electronAPI.ledger.raidDetails(raidId)
  } catch (error) {
    console.error('[ledger] 读取明细失败:', error)
    rows.value = []
  } finally {
    loading.value = false
  }
}

function onSelectionChange(picked: RaidDetailRow[]): void {
  selected.value = picked
}

function gold(value: number): string {
  return value.toLocaleString('zh-CN')
}

async function confirm(): Promise<void> {
  if (props.raidId === null) return
  if (selected.value.length === 0) {
    ElMessage.warning('先勾选要拆出去的明细')
    return
  }
  if (selected.value.length >= rows.value.length) {
    ElMessage.warning('不能把这一场的明细全部拆走')
    return
  }

  const lootIds = selected.value.filter((row) => row.kind === 'loot').map((row) => row.id)
  const accountIds = selected.value.filter((row) => row.kind === 'account').map((row) => row.id)

  submitting.value = true
  try {
    const result = await window.electronAPI.ledger.split(props.raidId, lootIds, accountIds)
    if (!result.ok) {
      ElMessage.error(result.reason)
      return
    }
    ElMessage.success('已拆出一条新场次')
    visible.value = false
    emit('done')
  } catch (error) {
    console.error('[ledger] 拆分失败:', error)
    ElMessage.error('拆分失败，详情见日志')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="拆分场次" width="620px" append-to-body>
    <p class="hint">
      {{ raidLabel }} 共 {{ rows.length }} 条明细。勾选要拆出去的部分，它们会组成一条新的草稿场次。
    </p>

    <el-table
      v-loading="loading"
      :data="rows"
      row-key="id"
      size="small"
      max-height="360"
      class="detail-table"
      empty-text="这一场没有明细"
      @selection-change="onSelectionChange"
    >
      <el-table-column type="selection" width="42" />
      <el-table-column label="类型" width="80">
        <template #default="{ row }">
          <el-tag size="small" effect="plain" :type="row.kind === 'loot' ? 'info' : 'primary'">
            {{ row.kind === 'loot' ? '掉落' : '收支' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="明细" min-width="180">
        <template #default="{ row }">
          <div class="cell-main">{{ row.label }}</div>
          <div class="cell-sub">{{ row.detail }}</div>
        </template>
      </el-table-column>
      <el-table-column label="金额" width="110" align="right">
        <template #default="{ row }">
          <span class="mono" :class="row.direction === 'expense' ? 'expense' : 'income'">
            {{ row.direction === 'expense' ? '-' : '+' }}{{ gold(row.amount) }}
          </span>
        </template>
      </el-table-column>
      <el-table-column label="时间" width="96">
        <template #default="{ row }">
          <span class="mono dim">{{
            row.occurredAt ? dayjs(row.occurredAt).format('MM-DD HH:mm') : '—'
          }}</span>
        </template>
      </el-table-column>
    </el-table>

    <template #footer>
      <span class="footer-note">已选 {{ selected.length }} 条</span>
      <el-button size="small" @click="visible = false">取消</el-button>
      <el-button
        size="small"
        type="primary"
        :loading="submitting"
        :disabled="selected.length === 0"
        @click="confirm"
      >
        拆出去
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.hint {
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.cell-main {
  font-size: 13px;
}

.cell-sub {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.mono {
  font-variant-numeric: tabular-nums;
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

.footer-note {
  margin-right: auto;
  float: left;
  font-size: 12px;
  line-height: 24px;
  color: var(--el-text-color-secondary);
}
</style>
