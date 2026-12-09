<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import dayjs from 'dayjs'
import type { EditLogEntry } from '@shared/types'

/**
 * 最近操作：合并 / 拆分的流水，可从这里撤销。
 *
 * 撤销是"按快照还原"，不是反操作；所以已撤销过的记录会明确标出来，不给点第二次。
 */
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  done: []
}>()

const loading = ref(false)
const rows = ref<EditLogEntry[]>([])
const undoing = ref<number | null>(null)

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value)
})

watch(
  () => props.modelValue,
  (open) => {
    if (open) void load()
  },
  { immediate: true }
)

async function load(): Promise<void> {
  loading.value = true
  try {
    rows.value = await window.electronAPI.ledger.recentEdits()
  } catch (error) {
    console.error('[ledger] 读取操作记录失败:', error)
    rows.value = []
  } finally {
    loading.value = false
  }
}

async function undo(entry: EditLogEntry): Promise<void> {
  try {
    await ElMessageBox.confirm(`撤销「${entry.summary}」？账本会回到操作前的样子。`, '撤销操作', {
      confirmButtonText: '撤销',
      cancelButtonText: '算了',
      type: 'warning'
    })
  } catch {
    return
  }

  undoing.value = entry.id
  try {
    const result = await window.electronAPI.ledger.undo(entry.id)
    if (!result.ok) {
      ElMessage.error(result.reason)
      return
    }
    ElMessage.success('已撤销')
    await load()
    emit('done')
  } catch (error) {
    console.error('[ledger] 撤销失败:', error)
    ElMessage.error('撤销失败，详情见日志')
  } finally {
    undoing.value = null
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="最近的改账" width="560px" append-to-body>
    <div v-loading="loading" class="edits">
      <div v-if="rows.length === 0 && !loading" class="empty">还没有合并或拆分过场次。</div>

      <div v-for="entry in rows" :key="entry.id" class="edit-row">
        <span class="edit-tag" :class="entry.op">{{ entry.op === 'merge' ? '合并' : '拆分' }}</span>
        <div class="edit-text">
          <span class="edit-summary">{{ entry.summary }}</span>
          <span class="edit-time">{{ dayjs(entry.createdAt).format('MM-DD HH:mm') }}</span>
        </div>
        <span v-if="entry.undone" class="edit-undone">已撤销</span>
        <el-button
          v-else
          size="small"
          link
          type="primary"
          :loading="undoing === entry.id"
          @click="undo(entry)"
        >
          撤销
        </el-button>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped>
.edits {
  min-height: 80px;
  max-height: 400px;
  overflow-y: auto;
}

.empty {
  padding: 28px 0;
  text-align: center;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.edit-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 2px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.edit-row:last-child {
  border-bottom: none;
}

.edit-tag {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 18px;
}

.edit-tag.merge {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.edit-tag.split {
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
}

.edit-text {
  flex: 1;
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}

.edit-summary {
  font-size: 13px;
}

.edit-time {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.edit-undone {
  flex: none;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}
</style>
