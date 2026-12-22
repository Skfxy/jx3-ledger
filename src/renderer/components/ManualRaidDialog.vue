<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import { composeManualStartedAt } from '@shared/manual-raid'
import GoldText from '@renderer/components/GoldText.vue'
import XinfaIcon from '@renderer/components/XinfaIcon.vue'
import XinfaLabel from '@renderer/components/XinfaLabel.vue'
import { XINFA_OPTIONS } from '@renderer/utils/xinfa-icons'

/**
 * 人工记一笔（E02-S5）。
 *
 * 形态定的是「表格式」：两列铺开、金额并排大字、净额实时算、Tab 走完全程回车就存。
 * 补录只填总额，没有明细：写库那一侧会锁住金额，任何后续导入都覆盖不了。
 * 时间可选——不填按当天 00:00，宁可显得像补录，也不编一个看着真实的开打时间。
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
const errorText = ref('')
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

const net = computed(() => (Number(form.income) || 0) - (Number(form.expense) || 0))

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
    errorText.value = ''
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

/** 回车即存；但下拉里的回车是在选选项，不能顺手把表单交出去 */
function onEnter(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  if (target?.closest('.el-select')) return
  event.preventDefault()
  void save()
}

async function save(): Promise<void> {  if (!form.characterName.trim()) {
    errorText.value = '先填角色名'
    return
  }
  if (!form.dungeonName.trim()) {
    errorText.value = '先填副本名'
    return
  }
  if (!form.date) {
    errorText.value = '选一下日期'
    return
  }
  if (form.income <= 0 && form.expense <= 0) {
    errorText.value = '收入和支出至少填一项'
    return
  }

  const startedAt = composeManualStartedAt(form.date, form.time)
  if (!startedAt) {
    errorText.value = '日期不合法'
    return
  }

  errorText.value = ''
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
      errorText.value = result.reason
      return
    }
    ElMessage.success('已记一笔')
    emit('done')
    visible.value = false
  } catch (error) {
    console.error('[ledger] 人工记账失败:', error)
    errorText.value = '保存失败，详情见日志'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" width="560px" append-to-body class="manual-dialog">
    <template #header>
      <div class="head">
        <div class="head-texts">
          <span class="head-eyebrow">补记一场</span>
          <span class="head-title">人工记一笔</span>
        </div>
        <span class="head-hint">Tab 逐格填 · 回车保存</span>
      </div>
    </template>

    <div class="grid" @keydown.enter.prevent="onEnter">
      <label class="fld">
        <span class="fld-label">角色</span>
        <el-select
          v-model="form.characterName"
          size="small"
          filterable
          allow-create
          default-first-option
          placeholder="选已有角色，或直接输入新名字"
          @change="onCharacterChange"
        >
          <el-option v-for="name in characterNames" :key="name" :label="name" :value="name" />
        </el-select>
      </label>

      <label class="fld">
        <span class="fld-label">区服</span>
        <el-input v-model="form.server" size="small" placeholder="留空记作「未知」" />
      </label>

      <label class="fld full">
        <span class="fld-label">副本</span>
        <el-input v-model="form.dungeonName" size="small" placeholder="例如 25人英雄洛阳之战" />
      </label>

      <label class="fld">
        <span class="fld-label">日期 / 时间</span>
        <div class="pair">
          <el-date-picker
            v-model="form.date"
            type="date"
            size="small"
            value-format="YYYY-MM-DD"
            placeholder="日期"
            class="grow"
          />
          <el-time-select
            v-model="form.time"
            size="small"
            start="00:00"
            step="00:15"
            end="23:45"
            clearable
            placeholder="可不填"
            class="clock"
          />
        </div>
      </label>

      <label class="fld">
        <span class="fld-label">心法</span>
        <el-select v-model="form.school" size="small" clearable placeholder="可不填">
          <template #prefix>
            <XinfaIcon v-if="form.school" :name="form.school" />
          </template>
          <el-option-group v-for="group in schoolGroups" :key="group.school" :label="group.school">
            <el-option v-for="name in group.names" :key="name" :label="name" :value="name">
              <XinfaLabel :name="name" />
            </el-option>
          </el-option-group>
        </el-select>
      </label>

      <label class="fld">
        <span class="fld-label">收入（金）</span>
        <el-input-number
          v-model="form.income"
          :min="0"
          :step="100"
          :controls="false"
          size="small"
          class="money"
        />
      </label>

      <label class="fld">
        <span class="fld-label">支出（金）</span>
        <el-input-number
          v-model="form.expense"
          :min="0"
          :step="100"
          :controls="false"
          size="small"
          class="money"
        />
      </label>

      <label class="fld full">
        <span class="fld-label">备注</span>
        <el-input v-model="form.note" size="small" maxlength="120" placeholder="可不填" />
      </label>

      <div class="sum">
        <span>这一场净额</span>
        <b :class="{ neg: net < 0 }"><GoldText :value="net" show-plus /></b>
      </div>

      <div class="err">{{ errorText }}</div>
    </div>

    <template #footer>
      <el-button size="small" @click="visible = false">算了</el-button>
      <el-button size="small" type="primary" :loading="saving" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.head-texts {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.head-eyebrow {
  color: var(--app-primary, #5b6cff);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.5px;
}

.head-title {
  font-size: 21px;
  font-weight: 800;
  letter-spacing: -0.3px;
  line-height: 1.3;
  color: var(--app-text, #1d2433);
}

.head-hint {
  margin-top: 6px;
  font-size: 11px;
  color: var(--app-muted, #98a1b5);
  white-space: nowrap;
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 14px;
}

.grid :deep(.el-select__wrapper),
.grid :deep(.el-input__wrapper),
.grid :deep(.el-textarea__inner) {
  min-height: 36px;
  border-radius: 10px;
  background: #f7f8fc;
  box-shadow: 0 0 0 1px #e5e9f4 inset;
  font-size: 12.5px;
}

.grid :deep(.el-select__wrapper.is-focused),
.grid :deep(.el-input__wrapper.is-focus) {
  background: #fff;
  box-shadow:
    0 0 0 1px #8f9fff inset,
    0 0 0 3px rgba(91, 108, 255, 0.12);
}

.fld {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.fld.full {
  grid-column: 1 / -1;
}

.fld-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--app-text-2, #626c80);
}

.pair {
  display: flex;
  gap: 6px;
}

.grow {
  flex: 1;
  min-width: 0;
}

.clock {
  width: 104px;
  flex: none;
}

.money {
  width: 100%;
}

.money :deep(.el-input__inner) {
  font-size: 17px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: left;
  height: 32px;
}

.sum {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-radius: 12px;
  background: #f4f6fd;
  font-size: 12px;
  color: var(--app-text-2, #626c80);
}

.sum b {
  font-size: 16px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--app-success, #12a067);
}

.sum b.neg {
  color: var(--app-danger, #e34f6b);
}

.err {
  grid-column: 1 / -1;
  min-height: 14px;
  font-size: 11px;
  color: var(--el-color-danger);
}
</style>
