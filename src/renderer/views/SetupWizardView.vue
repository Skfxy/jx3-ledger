<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import PageShell from '@renderer/components/PageShell.vue'
import { useAppStore } from '@renderer/stores/app'
import type { GameDirInspection, SaveGameDirError } from '@shared/types'

const appStore = useAppStore()
const router = useRouter()

/** 用户选中的目录；空串表示还没选 */
const selected = ref('')
const label = ref('正式服')
/** 主进程给出的检查结论：定位到哪、五项过没过 */
const inspection = ref<GameDirInspection | null>(null)
const picking = ref(false)
const saving = ref(false)

const ERROR_TEXT: Record<SaveGameDirError, string> = {
  INVALID_ARGUMENT: '目录不能为空',
  NOT_ABSOLUTE_PATH: '请选择完整的绝对路径',
  DUPLICATE_ROOT: '这个目录已经配过了',
  VALIDATION_FAILED: '目录没通过检查，请按上面的提示重选',
  WRITE_FAILED: '配置写入失败，请检查数据目录权限'
}

/** 硬性项全过、只有软性项没过：允许保存，但按钮要说清后果 */
const softOnly = computed(
  () =>
    inspection.value !== null &&
    inspection.value.canSave &&
    inspection.value.checks.some((check) => !check.passed)
)

const alertType = computed(() => {
  if (!inspection.value) return 'info'
  if (!inspection.value.canSave) return 'error'
  return softOnly.value ? 'warning' : 'success'
})

const saveLabel = computed(() => (softOnly.value ? '仍然保存（标记为待诊断）' : '保存并开始记账'))

async function chooseDirectory(): Promise<void> {
  picking.value = true
  try {
    const picked = await appStore.pickGameDir()
    if (!picked) return
    selected.value = picked
    inspection.value = await appStore.inspectGameDir(picked)
  } finally {
    picking.value = false
  }
}

async function save(): Promise<void> {
  if (!selected.value) {
    ElMessage.warning('先选一个目录')
    return
  }
  if (!inspection.value?.canSave) {
    ElMessage.error('目录没通过检查，先按提示换一个')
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
            <p class="hint">
              选游戏根目录、bin 或 interface 都行，工具会在上下两层里自己找到 MY#DATA。
            </p>
          </div>
        </li>
        <li class="step">
          <span class="index">2</span>
          <div class="body">
            <p class="label">确认检查结果</p>
            <p class="hint">硬性项没过就不让存；只有软性项没过（比如还没打过本）可以存，标成「待诊断」。</p>
          </div>
        </li>
      </ol>

      <div class="field">
        <el-input :model-value="selected" readonly placeholder="还没有选择目录" class="path" />
        <el-button :loading="picking" @click="chooseDirectory">选择目录</el-button>
      </div>

      <div v-if="inspection" class="result">
        <el-alert :type="alertType" :closable="false" show-icon :title="inspection.message" />

        <ul class="checks">
          <li
            v-for="check in inspection.checks"
            :key="check.id"
            :class="['check', check.passed ? 'ok' : check.level === 'hard' ? 'bad' : 'warn']"
          >
            <el-icon class="check-icon">
              <component :is="check.passed ? 'CircleCheck' : 'Warning'" />
            </el-icon>
            <span class="check-label">{{ check.label }}</span>
            <span v-if="!check.passed" class="check-msg">{{ check.message }}</span>
          </li>
        </ul>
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
        <el-button
          type="primary"
          :loading="saving"
          :disabled="!inspection?.canSave"
          @click="save"
        >
          {{ saveLabel }}
        </el-button>
      </div>

      <p class="footnote">
        检查过程只读目录、不写不改。环境检测报告与失效复检分别在 E01-S4、E01-S3。
      </p>
    </div>
  </PageShell>
</template>

<style scoped>
.wizard {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 680px;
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

.result {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.checks {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.check {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
  line-height: 1.6;
}

.check-icon {
  flex-shrink: 0;
  transform: translateY(2px);
}

.check-label {
  color: var(--el-text-color-regular);
}

.check-msg {
  color: var(--el-text-color-secondary);
}

.check.ok .check-icon {
  color: var(--el-color-success);
}

.check.warn .check-icon {
  color: var(--el-color-warning);
}

.check.bad .check-icon {
  color: var(--el-color-danger);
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
