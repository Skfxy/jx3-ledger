<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import { composeManualStartedAt } from '@shared/manual-raid'
import { XINFA_OPTIONS } from '@renderer/utils/xinfa-icons'

/**
 * 人工记一笔（E02-S5）。
 *
 * 补录只填总额，没有明细：写库那一侧会锁住金额，任何后续导入都覆盖不了。
 * 时间是可选的——不填就落当天 00:00，宁可显示得像补录，也不编一个看起来真实的开打时间。
 */
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  done: []
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value)
})

const saving = ref(false)
const characters = ref<Array<{ name: string; server: string; school: string }>>([])

const characterNames = computed(() => [...new Set(characters.value.map((row) => row.name))])

function blankForm(): {
  characterName: string
  server: string
  school: string
  dungeonName: string
  date: string
  time: string
  income: number
  expense: number
  note: string
} {
  return {
    characterName: '',
    server: '',
    school: '',
    dungeonName: '',
    date: dayjs().format('YYYY-MM-DD'),
    time: '',
    income: 0,
    expense: 0,
    note: ''
  }
}

const form = reactive(blankForm())

/** 心法按门派分组，下拉里一眼看出这门心法属于哪个门派 */
const schoolGroups = computed(() => {
  const groups = new Map<string, string[]>()
  for (const item of XINFA_OPTIONS) {
    const names = groups.get(item.school) ?? []
    names.push(item.name)
    groups.set(item.school, names)
  }
  return [...groups.entries()].map(([school, names]) => ({ school, names }))
})

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    Object.assign(form, blankForm())
    void loadCharacters()
  }
)

async function loadCharacters(): Promise<void> {
  try {
    const rows = await window.electronAPI.character.list()
    characters.value = rows.map((row) => ({ name: row.name, server: row.server, school: row.school }))
  } catch (error) {
    console.error('[ledger] 读取角色列表失败:', error)
    characters.value = []
  }
}

/**
 * 选中已有角色就把区服、心法一并带过来。
 * 不带的话，用户漏填区服会被存成另一个「未知」档案，同一个人的账就此分成两条。
 */
function onCharacterChange(name: string): void {
  const hit = characters.value.find((row) => row.name === name)
  if (!hit) return
  if (hit.server && hit.server !== '未知') form.server = hit.server
  if (hit.school) form.school = hit.school
}

async function save(): Promise<void> {
  if (!form.characterName.trim()) {
    ElMessage.warning('先填角色名')
    return
  }
  if (!form.dungeonName.trim()) {
    ElMessage.warning('先填副本名')
    return
  }
  if (!form.date) {
    ElMessage.warning('选一下日期')
    return
  }
  if (form.income <= 0 && form.expense <= 0) {
    ElMessage.warning('收入和支出至少填一项')
    return
  }

  const startedAt = composeManualStartedAt(form.date, form.time)
  if (!startedAt) {
    ElMessage.warning('日期不合法')
    return
  }
  saving.value = true
  try {
    const result = await window.electronAPI.ledger.createManual({
      characterName: form.characterName,
      server: form.server,
      school: form.school,
      dungeonName: form.dungeonName,
      startedAt,
      income: form.income,
      expense: form.expense,
      note: form.note
    })
    if (!result.ok) {
      ElMessage.error(result.reason)
      return
    }
    ElMessage.success('已记一笔')
    emit('done')
    visible.value = false
  } catch (error) {
    console.error('[ledger] 人工记账失败:', error)
    ElMessage.error('保存失败，详情见日志')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="人工记一笔" width="560px" append-to-body>
    <div class="form">
      <div class="row">
        <label class="label">角色</label>
        <el-select
          v-model="form.characterName"
          class="field"
          size="small"
          filterable
          allow-create
          default-first-option
          placeholder="选已有角色，或直接输入新名字"
          @change="onCharacterChange"
        >
          <el-option v-for="name in characterNames" :key="name" :label="name" :value="name" />
        </el-select>
      </div>

      <div class="row">
        <label class="label">区服</label>
        <el-input
          v-model="form.server"
          class="field"
          size="small"
          placeholder="留空记作「未知」"
        />
      </div>

      <div class="row">
        <label class="label">心法</label>
        <el-select v-model="form.school" class="field" size="small" clearable placeholder="可不填">
          <el-option-group
            v-for="group in schoolGroups"
            :key="group.school"
            :label="group.school"
          >
            <el-option v-for="name in group.names" :key="name" :label="name" :value="name" />
          </el-option-group>
        </el-select>
      </div>

      <div class="row">
        <label class="label">副本</label>
        <el-input
          v-model="form.dungeonName"
          class="field"
          size="small"
          placeholder="例如 25人英雄洛阳之战"
        />
      </div>

      <div class="row">
        <label class="label">时间</label>
        <div class="field field-inline">
          <el-date-picker
            v-model="form.date"
            type="date"
            size="small"
            value-format="YYYY-MM-DD"
            placeholder="日期"
            class="date"
          />
          <el-time-select
            v-model="form.time"
            size="small"
            start="00:00"
            step="00:15"
            end="23:45"
            clearable
            placeholder="可不填"
            class="time"
          />
        </div>
      </div>

      <div class="row">
        <label class="label">收入</label>
        <el-input-number v-model="form.income" :min="0" :step="100" size="small" class="field" />
      </div>

      <div class="row">
        <label class="label">支出</label>
        <el-input-number v-model="form.expense" :min="0" :step="100" size="small" class="field" />
      </div>

      <div class="row">
        <label class="label">备注</label>
        <el-input
          v-model="form.note"
          type="textarea"
          :rows="2"
          size="small"
          maxlength="120"
          show-word-limit
          placeholder="可不填"
        />
      </div>

      <p class="hint">时间不填按当天 00:00 记。手动补录的场次不参与支出明细展开。</p>
    </div>

    <template #footer>
      <el-button size="small" @click="visible = false">算了</el-button>
      <el-button size="small" type="primary" :loading="saving" @click="save">保存</el-button>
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
  align-items: flex-start;
  gap: 12px;
}

.label {
  flex: none;
  width: 48px;
  padding-top: 6px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.field {
  flex: 1;
  min-width: 0;
}

.field-inline {
  display: flex;
  gap: 8px;
}

.date {
  flex: 1;
  min-width: 0;
}

.time {
  width: 120px;
  flex: none;
}

.hint {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
}
</style>
