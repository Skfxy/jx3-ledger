<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import PageShell from '@renderer/components/PageShell.vue'
import { useAppStore } from '@renderer/stores/app'
import type { SaveGameDirError } from '@shared/types'

const appStore = useAppStore()
const router = useRouter()

/** 用户选中的目录。空串表示还没选 */
const selected = ref('')
const label = ref('正式服')
const saving = ref(false)
const picking = ref(false)

const ERROR_TEXT: Record<SaveGameDirError, string> = {
  INVALID_ARGUMENT: '目录不能为空',
  NOT_ABSOLUTE_PATH: '请选择完整的绝对路径',
  DUPLICATE_ROOT: '这个目录已经配过了',
  WRITE_FAILED: '配置写入失败，请检查数据目录权限'
}

async function chooseDirectory(): Promise<void> {
  picking.value = true
  try {
    const picked = await appStore.pickGameDir()
    if (picked) selected.value = picked
  } finally {
    picking.value = false
  }
}

async function save(): Promise<void> {
  if (selected.value.length === 0) {
    ElMessage.warning('先选一个目录')
    return
  }
  saving.value = true
  try {
    const result = await appStore.saveGameDir({ root: selected.value, label: label.value })
    if (result.ok) {
      ElMessage.success('已保存，可以开始记账了')
      await router.replace({ name: 'ledger' })
    } else {
      ElMessage.error(ERROR_TEXT[result.error])
    }
  } finally {
    saving.value = false
  }
}

async function cancel(): Promise<void> {
  appStore.cancelWizard()
  await router.replace({ name: 'ledger' })
}
</script>

<template>
  <PageShell
    title="游戏目录配置"
    description="先告诉工具剑三装在哪。程序不会自己猜路径——猜错了你只会看到「软件没反应」，不如你自己选一次。"
    requirement="FR-00"
  >
    <div class="wizard">
      <ol class="steps">
        <li class="step">
          <span class="index">1</span>
          <div class="body">
            <p class="label">选择剑三安装目录</p>
            <p class="hint">选游戏根目录、bin 或 interface 都行，下一步会自己找到 MY#DATA。</p>
          </div>
        </li>
        <li class="step">
          <span class="index">2</span>
          <div class="body">
            <p class="label">给它起个名字</p>
            <p class="hint">同时装了正式服和怀旧服时，两边账本靠这个名字区分。</p>
          </div>
        </li>
      </ol>

      <div class="field">
        <el-input :model-value="selected" readonly placeholder="还没有选择目录" class="path" />
        <el-button :loading="picking" @click="chooseDirectory">选择目录</el-button>
      </div>

      <div class="field">
        <el-input
          v-model="label"
          maxlength="12"
          show-word-limit
          placeholder="如「正式服」「怀旧服」"
          class="label-input"
        />
      </div>

      <div class="actions">
        <el-button text @click="cancel">暂不配置</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存并开始记账</el-button>
      </div>

      <p class="footnote">
        这一步只记住你选的路径，不会碰游戏目录里的任何文件。目录定位与校验在 E01-S2 接入。
      </p>
    </div>
  </PageShell>
</template>

<style scoped>
.wizard {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 640px;
}

.steps {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.step {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--el-color-primary);
  color: #fff;
  font-size: 12px;
  flex-shrink: 0;
  margin-top: 2px;
}

.label {
  margin: 0 0 2px;
  font-size: 13px;
  font-weight: 600;
}

.hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.field {
  display: flex;
  gap: 8px;
  align-items: center;
}

.path {
  flex: 1;
}

.label-input {
  max-width: 240px;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.footnote {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}
</style>
