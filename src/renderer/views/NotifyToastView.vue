<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { formatAutoRecordedMessage } from '@shared/auto-record'
import type { AutoRecordedPayload } from '@shared/types'

/**
 * 自动记账成功的置顶文字提示条（独立透明小窗）。
 * 不抢焦点，悬停在游戏画面上方；点击任意处打开对应场次详情。
 */

const payload = ref<AutoRecordedPayload | null>(null)
let unsubscribe: (() => void) | null = null

onMounted(() => {
  const root = document.documentElement
  const body = document.body
  root.style.background = 'transparent'
  body.style.background = 'transparent'
  body.style.margin = '0'
  body.style.overflow = 'hidden'

  unsubscribe = window.electronAPI.notifyToast.onShow((next) => {
    payload.value = next
  })
})

onUnmounted(() => {
  unsubscribe?.()
  unsubscribe = null
  const root = document.documentElement
  root.style.background = ''
  document.body.style.background = ''
})

function openDetail(): void {
  if (payload.value) window.electronAPI.notifyToast.openRaid(payload.value.raidId)
}
</script>

<template>
  <div class="toast-root">
    <button
      v-if="payload"
      :key="payload.recordedAt"
      class="toast-card"
      type="button"
      title="点击查看这场账本详情"
      @click="openDetail"
    >
      <span class="badge" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none">
          <path
            d="M5 12.5l4.2 4.2L19 7"
            stroke="currentColor"
            stroke-width="2.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </span>
      <span class="body">
        <span class="title">记账成功</span>
        <span class="message">{{ formatAutoRecordedMessage(payload) }}</span>
      </span>
      <span class="hint">查看</span>
    </button>
  </div>
</template>

<style scoped>
.toast-root {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  padding: 4px;
  font-family: 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif;
}

.toast-card {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border: 1px solid rgba(163, 255, 213, 0.28);
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(20, 78, 58, 0.97), rgba(14, 58, 49, 0.97));
  box-shadow:
    0 10px 28px rgba(0, 0, 0, 0.38),
    inset 0 1px 0 rgba(255, 255, 255, 0.1);
  color: #f2fff9;
  text-align: left;
  cursor: pointer;
  animation: toast-in 0.22s cubic-bezier(0.23, 1, 0.32, 1);
  transition:
    transform 0.14s ease,
    filter 0.14s ease;
}

.toast-card:hover {
  filter: brightness(1.06);
}

.toast-card:active {
  transform: scale(0.98);
}

.badge {
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgba(108, 240, 180, 0.18);
  color: #6cf0b4;
}

.body {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #7ef5c2;
}

.message {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  word-break: break-word;
}

.hint {
  flex: 0 0 auto;
  padding: 4px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  color: rgba(242, 255, 249, 0.88);
  font-size: 12px;
}

@keyframes toast-in {
  from {
    opacity: 0;
    transform: translateY(-8px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
</style>