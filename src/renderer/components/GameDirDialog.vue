<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import DirChecks from '@renderer/components/DirChecks.vue'
import { useAppStore } from '@renderer/stores/app'
import { GAME_DIR_ERROR_TEXT } from '@renderer/utils/game-dir-messages'
import type { GameDir, GameDirInspection } from '@shared/types'

/**
 * 添加 / 修改游戏目录的弹窗。
 * 选完目录立刻走主进程检查，硬性项没过就不让存；
 * 修改时换路径同样重新检查，改名不动路径则沿用原来的结论。
 */
const props = defineProps<{ modelValue: boolean; dir: GameDir | null }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; saved: [] }>()

const appStore = useAppStore()

const path = ref('')
const label = ref('正式服')
const inspection = ref<GameDirInspection | null>(null)
const picking = ref(false)
const saving = ref(false)

const title = computed(() => (props.dir ? '修改游戏目录' : '添加游戏目录'))

/** 改名不动路径时不需要重新选目录，但保留"重新选择"的入口 */
async function inspect(): Promise<void> {
  if (!path.value) return
  inspection.value = await appStore.inspectGameDir(path.value)
}

watch(
  () => props.modelValue,
  (visible) => {
    if (!visible) return
    path.value = props.dir?.root ?? ''
    label.value = props.dir?.label ?? '正式服'
    inspection.value = null
    if (path.value) void inspect()
  }
)

async function chooseDirectory(): Promise<void> {
  picking.value = true
  try {
    const picked = await appStore.pickGameDir()
    if (!picked) return
    path.value = picked
    await inspect()
  } finally {
    picking.value = false
  }
}

async function save(): Promise<void> {
  if (!path.value) {
    ElMessage.warning('先选一个目录')
    return
  }
  if (!inspection.value?.canSave) {
    ElMessage.error('目录没通过检查，先按提示换一个')
    return
  }

  saving.value = true
  try {
    const result = props.dir
      ? await appStore.updateGameDir({ id: props.dir.id, root: path.value, label: label.value })
      : await appStore.saveGameDir({ root: path.value, label: label.value })

    if (!result.ok) {
      ElMessage.error(GAME_DIR_ERROR_TEXT[result.error])
      return
    }
    ElMessage.success(props.dir ? '已更新，采集会按新目录走' : '已添加')
    emit('saved')
    emit('update:modelValue', false)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="620px"
    :close-on-click-modal="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="form">
      <div class="row">
        <el-input :model-value="path" readonly placeholder="还没有选择目录" class="path" />
        <el-button :loading="picking" @click="chooseDirectory">选择目录</el-button>
      </div>

      <el-alert
        v-if="inspection"
        :type="inspection.canSave ? 'success' : 'error'"
        :closable="false"
        show-icon
        :title="inspection.message"
      />
      <DirChecks v-if="inspection" :checks="inspection.checks" />

      <div class="row">
        <span class="label">名称</span>
        <el-input
          v-model="label"
          maxlength="12"
          show-word-limit
          placeholder="如「正式服」「怀旧服」"
          class="label-input"
        />
      </div>
    </div>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!inspection?.canSave" @click="save">
        保存
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.path {
  flex: 1;
}

.label {
  font-size: 13px;
  color: var(--el-text-color-regular);
  flex-shrink: 0;
}

.label-input {
  max-width: 240px;
}
</style>
