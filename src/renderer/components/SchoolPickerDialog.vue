<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { PendingCharacter } from '@shared/types'
import XinfaLabel from '@renderer/components/XinfaLabel.vue'
import { XINFA_OPTIONS } from '@renderer/utils/xinfa-icons'

/**
 * 心法确认（E02-S6）。
 *
 * 只问一件事：这些角色的心法是什么。
 * 逐个选、选完即存，不要求用户一次性填完——中途关掉也不会丢已存的。
 *
 * 不做「自动推断结果预选」：推断两路数据源都还没通（见 character-school.ts），
 * 预选一个空的或者猜的值，用户很容易直接点确认，等于把错误固化。
 */

const props = defineProps<{
  modelValue: boolean
  characters: PendingCharacter[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  /** 某个角色存好了，父组件据此刷新列表 */
  saved: [characterId: number]
  /** 点了「稍后再说」：本次运行别再弹 */
  dismiss: []
}>()

const savingId = ref<number | null>(null)
/** 已经存好的 id，存完立刻从待选里划掉，视觉上给出"处理过了"的反馈 */
const doneIds = ref<number[]>([])

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const remaining = computed(() =>
  props.characters.filter((item) => !doneIds.value.includes(item.id))
)

/** 按门派分组的下拉：30 条平铺太长，同门派的挨在一起才好找 */
const groups = computed(() => {
  const map = new Map<string, string[]>()
  for (const item of XINFA_OPTIONS) {
    const list = map.get(item.school) ?? []
    list.push(item.name)
    map.set(item.school, list)
  }
  return [...map.entries()].map(([school, names]) => ({ school, names }))
})

watch(
  () => props.modelValue,
  (open) => {
    // 每次重新打开都把「已完成」清掉，别让上一轮的勾选残留
    if (open) doneIds.value = []
  }
)

async function pick(character: PendingCharacter, school: string): Promise<void> {  if (!school || savingId.value !== null) return
  savingId.value = character.id
  try {
    const result = await window.electronAPI.character.setSchool(character.id, school)
    if (!result.ok) {
      ElMessage.error(
        result.reason === 'unknown-school' ? '这个心法不在表内，请重新选' : '角色不存在，可能已被删除'
      )
      return
    }
    doneIds.value.push(character.id)
    emit('saved', character.id)
    if (remaining.value.length === 0) {
      visible.value = false
      ElMessage.success('心法都记下了，以后不会再问')
    }
  } catch (error) {
    console.error('[character] 写心法失败', error)
    ElMessage.error('保存失败，详情见日志')
  } finally {
    savingId.value = null
  }
}

/** 「稍后再说」只关本次弹框并让父组件本运行别再弹，不写库、不留标记 */
function later(): void {
  visible.value = false
  emit('dismiss')
}
</script>

<template>
  <el-dialog
    v-model="visible"
    title="这些角色用什么心法？"
    width="520"
    align-center
    data-testid="school-picker"
  >
    <p class="hint">
      心法决定头像和门派配色。选一次就记住，同一个角色不会再问。
    </p>

    <div class="list">
      <div v-for="item in remaining" :key="item.id" class="row">
        <div class="who">
          <span class="name">{{ item.name }}</span>
          <span class="server">{{ item.server || '未知区服' }}</span>
        </div>
        <el-select
          :model-value="''"
          placeholder="选择心法"
          size="small"
          class="picker"
          :loading="savingId === item.id"
          :disabled="savingId !== null"
          :fit-input-width="false"
          filterable
          @change="(value: string) => pick(item, value)"
        >
          <el-option-group v-for="group in groups" :key="group.school" :label="group.school">
            <el-option v-for="name in group.names" :key="name" :label="name" :value="name">
              <XinfaLabel :name="name" />
            </el-option>
          </el-option-group>
        </el-select>
      </div>
      <p v-if="remaining.length === 0" class="empty">都选完了。</p>
    </div>

    <template #footer>
      <el-button @click="later">稍后再说</el-button>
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

.list {
  display: flex;
  flex-direction: column;
  max-height: 360px;
  overflow: auto;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.row:last-child {
  border-bottom: none;
}

.who {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.name {
  font-size: 13px;
  color: var(--el-text-color-primary);
}

.server {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.picker {
  width: 180px;
  flex: none;
}

.empty {
  margin: 12px 0 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
