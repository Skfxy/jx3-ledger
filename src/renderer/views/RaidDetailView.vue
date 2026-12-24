<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import dayjs from 'dayjs'
import PageShell from '@renderer/components/PageShell.vue'
import GoldText from '@renderer/components/GoldText.vue'
import type { RaidDetailData } from '@shared/types'

const route = useRoute()
const router = useRouter()

const loading = ref(true)
const detail = ref<RaidDetailData | null>(null)
const deleting = ref(false)
let unsubscribe: (() => void) | null = null

const raidId = computed(() => Number(route.params.id))

async function load(): Promise<void> {
  loading.value = true
  try {
    detail.value = Number.isInteger(raidId.value) ? await window.electronAPI.ledger.raidDetail(raidId.value) : null
  } catch (error) {
    console.error('[raid-detail] 读取场次详情失败', error)
    detail.value = null
  } finally {
    loading.value = false
  }
}

function timeOf(value: string | null): string {
  if (!value) return '时间未知'
  const parsed = dayjs(value)
  return parsed.isValid() ? parsed.format('MM-DD HH:mm:ss') : value
}

const sourceLabel: Record<RaidDetailData['source'], string> = { auto: '聊天记录', manual: '手记' }
const statusLabel: Record<RaidDetailData['status'], string> = {
  draft: '草稿',
  confirmed: '已确认',
  excluded: '已排除'
}
const sourceKindLabel: Record<string, string> = {
  settle: '结算提示',
  income: '工资到账',
  purchase: '本角色购买',
  dungeon: '副本名'
}

function accountLabel(kind: string, direction: string): string {
  if (direction === 'income') {
    if (kind === 'salary') return '工资到账'
    if (kind === 'subsidy') return '补贴'
    return kind === 'manual' ? '手动收入' : '收入'
  }
  if (kind === 'trade') return '购买花费'
  return kind === 'manual' ? '手动支出' : '支出'
}

function goBack(): void {
  void router.push('/ledger')
}

async function askDelete(): Promise<void> {
  const current = detail.value
  if (!current || deleting.value) return
  try {
    await ElMessageBox.confirm(
      `${current.character} · ${current.dungeon}\n日期：${timeOf(current.endedAt || current.startedAt)}\n\n删除后无法恢复，自动识别产生的记录也不会再被重新导入。`,
      '删除这条账目？',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }
  deleting.value = true
  try {
    const result = await window.electronAPI.ledger.deleteRaid(current.id)
    if (!result.ok) {
      ElMessage.error(result.reason ?? '删除失败')
      return
    }
    ElMessage.success('已删除账目')
    void router.push('/ledger')
  } catch (error) {
    console.error('[raid-detail] 删除账目失败:', error)
    ElMessage.error('删除失败，详情见日志')
  } finally {
    deleting.value = false
  }
}

onMounted(() => {
  void load()
  unsubscribe = window.electronAPI.ledger.onChanged(() => {
    void load()
  })
})

onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<template>
  <PageShell
    title="场次详情"
    description="这一场的收入、支出、净额，以及每一笔数字对应的聊天记录原文。"
  >
    <div class="detail">
      <div class="detail-bar">
        <el-button size="small" @click="goBack">返回账本</el-button>
        <el-button
          v-if="detail"
          size="small"
          type="danger"
          plain
          :loading="deleting"
          data-testid="raid-detail-delete"
          @click="askDelete"
        >
          删除账目
        </el-button>
      </div>

      <p v-if="loading" class="state-note">正在读这一场的详情…</p>
      <p v-else-if="!detail" class="state-note">没有找到这一场记录，可能已被合并或删除。</p>

      <template v-else>
        <header class="head">
          <div class="head-main">
            <h3 class="dungeon-name">{{ detail.dungeon }}</h3>
            <div class="head-meta">
              <span class="character">{{ detail.character }}</span>
              <span class="server">{{ detail.server }}</span>
              <span v-if="detail.xinfa" class="xinfa">{{ detail.xinfa }}</span>
              <span class="time">{{ timeOf(detail.startedAt) }} ~ {{ timeOf(detail.endedAt) }}</span>
            </div>
          </div>
          <div class="head-tags">
            <span class="pill" :class="detail.source === 'manual' ? 'is-manual' : ''">
              {{ sourceLabel[detail.source] }}
            </span>
            <span class="pill is-status">{{ statusLabel[detail.status] }}</span>
            <span v-if="detail.includeInStats" class="pill is-muted">计入统计</span>
            <span v-else class="pill is-muted">不计入统计</span>
          </div>
        </header>

        <section class="metrics">
          <div class="metric-card">
            <span class="metric-label">收入</span>
            <span class="metric-value money-in"><GoldText :value="detail.income" /></span>
            <span class="metric-note">来自工资到账与补贴</span>
          </div>
          <div class="metric-card">
            <span class="metric-label">支出</span>
            <span class="metric-value money-out"><GoldText :value="detail.expense" /></span>
            <span class="metric-note">来自本角色竞拍花费</span>
          </div>
          <div class="metric-card">
            <span class="metric-label">净额</span>
            <span class="metric-value" :class="detail.net >= 0 ? 'money-in' : 'money-out'">
              <GoldText :value="detail.net" show-plus />
            </span>
            <span class="metric-note">收入减支出</span>
          </div>
        </section>

        <p v-if="detail.note" class="note-line">{{ detail.note }}</p>

        <section class="block">
          <h4 class="block-title">收支明细</h4>
          <div v-if="detail.accounts.length === 0" class="state-note">这一场没有收支明细。</div>
          <ul v-else class="account-list">
            <li v-for="item in detail.accounts" :key="item.id" class="account-row">
              <span class="account-kind">{{ accountLabel(item.kind, item.direction) }}</span>
              <span class="account-time">{{ timeOf(item.occurredAt) }}</span>
              <span class="account-amount" :class="item.direction === 'income' ? 'money-in' : 'money-out'">
                <GoldText :value="item.direction === 'income' ? item.amount : -item.amount" show-plus />
              </span>
            </li>
          </ul>
        </section>

        <section class="block">
          <h4 class="block-title">来源消息</h4>
          <p class="block-desc">记账时依据的聊天记录原文，只保留系统与第一人称确认过的消息。</p>
          <div v-if="detail.sources.length === 0" class="state-note">
            这一场没有存下来源原文（老账或手动记账）。
          </div>
          <ol v-else class="timeline">
            <li v-for="source in detail.sources" :key="source.id" class="timeline-row">
              <span class="timeline-time">{{ timeOf(source.occurredAt) }}</span>
              <span class="timeline-tag">{{ sourceKindLabel[source.kind] ?? source.kind }}</span>
              <span class="timeline-text">{{ source.text }}</span>
            </li>
          </ol>
        </section>
      </template>
    </div>
  </PageShell>
</template>

<style scoped>
.detail {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.detail-bar {
  display: flex;
  justify-content: flex-start;
}

.state-note {
  margin: 0;
  padding: 12px 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.head-main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.dungeon-name {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}

.head-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.character {
  color: var(--el-text-color-primary);
  font-weight: 600;
}

.head-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}

.pill {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 20px;
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-7);
}

.pill.is-manual {
  color: var(--el-color-warning-dark-2);
  background: var(--el-color-warning-light-9);
  border-color: var(--el-color-warning-light-7);
}

.pill.is-status {
  color: var(--el-text-color-regular);
  background: var(--el-fill-color-light);
  border-color: var(--el-border-color-lighter);
}

.pill.is-muted {
  color: var(--el-text-color-secondary);
  background: transparent;
  border-color: var(--el-border-color-lighter);
}

.metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.metric-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
}

.metric-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.metric-value {
  font-size: 18px;
  font-weight: 600;
}

.metric-note {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.money-in {
  color: var(--el-color-success);
}

.money-out {
  color: var(--el-color-danger);
}

.note-line {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.block-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.block-desc {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.account-list,
.timeline {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.account-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  font-size: 13px;
}

.account-kind {
  font-weight: 500;
  min-width: 76px;
}

.account-time {
  flex: 1;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.account-amount {
  font-weight: 600;
}

.timeline-row {
  display: grid;
  grid-template-columns: 110px 84px minmax(0, 1fr);
  gap: 10px;
  align-items: baseline;
  padding: 6px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
  font-size: 13px;
}

.timeline-row:last-child {
  border-bottom: none;
}

.timeline-time {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.timeline-tag {
  justify-self: start;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 20px;
  color: var(--el-text-color-regular);
  background: var(--el-fill-color-light);
}

.timeline-text {
  word-break: break-all;
  color: var(--el-text-color-primary);
}
</style>