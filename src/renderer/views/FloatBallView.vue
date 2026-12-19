<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { useAppStore } from '@renderer/stores/app'

/**
 * 悬浮球本体（E05-S3）。
 *
 * 这个 56×56 的窗口只有三种动作：单击、拖动、右键。三者的判别都在这里：
 * 位移超过 4px 才算拖动，否则松手按单击处理——手抖一下不该把主窗口弹出来。
 *
 * 拖动时只改自己的 `transform`，松手才把总位移交给主进程一次。
 * 每帧一次 IPC 会让窗口位置和鼠标之间持续差一帧，看起来就是"球在拖影"。
 */

const MOVE_THRESHOLD = 4

const appStore = useAppStore()

/** 悬浮球窗口没有侧栏，悬停提示与窗口标题带上当前角色 */
const roleSummary = computed(() => {
  const role = appStore.currentRole
  if (!role) return '当前未检测到在线角色'
  return `当前角色：${role.name}·${role.server}${role.school ? ` · ${role.school}` : ''}`
})

const ballTitle = computed(
  () => `${roleSummary.value} · 单击显示 / 隐藏账本 · 右键菜单 · 拖动可移动`
)

const offset = ref({ x: 0, y: 0 })
const dragging = ref(false)

let origin = { x: 0, y: 0 }
let moved = false

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  dragging.value = true
  moved = false
  origin = { x: event.clientX, y: event.clientY }
  offset.value = { x: 0, y: 0 }
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value) return
  const dx = event.clientX - origin.x
  const dy = event.clientY - origin.y
  if (!moved && Math.abs(dx) + Math.abs(dy) < MOVE_THRESHOLD) return
  moved = true
  offset.value = { x: dx, y: dy }
}

function onPointerUp(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = false
  const dx = event.clientX - origin.x
  const dy = event.clientY - origin.y
  offset.value = { x: 0, y: 0 }

  if (!moved) {
    window.electronAPI.floatBall.click()
    return
  }
  void window.electronAPI.floatBall.move(dx, dy)
}

function onContextMenu(event: MouseEvent): void {
  event.preventDefault()
  window.electronAPI.floatBall.openMenu()
}

// 球窗口没有页面可导航，滚轮也不该做任何事
function onWheel(event: WheelEvent): void {
  event.preventDefault()
}

/**
 * 透明底只能在这里改：`html, body` 的样式写在 scoped 里不会生效，
 * 写成全局又会把主窗口也搞成透明——两个窗口共用同一个 index.html。
 * 所以进这个路由时改一次，离开时还原。
 */
let previousBodyBackground = ''
let previousBodyMargin = ''

onMounted(() => {
  const root = document.documentElement
  const body = document.body
  previousBodyBackground = body.style.background
  previousBodyMargin = body.style.margin
  root.style.background = 'transparent'
  body.style.background = 'transparent'
  body.style.margin = '0'
  body.style.overflow = 'hidden'
})

watchEffect(() => {
  document.title = `账本悬浮球 · ${roleSummary.value}`
})

onBeforeUnmount(() => {
  dragging.value = false
  document.title = '剑网三副本账本'
  const root = document.documentElement
  root.style.background = ''
  document.body.style.background = previousBodyBackground
  document.body.style.margin = previousBodyMargin
  document.body.style.overflow = ''
})
</script>

<template>
  <div
    class="ball"
    :class="{ dragging }"
    :style="{ transform: `translate(${offset.x}px, ${offset.y}px)` }"
    :title="ballTitle"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @contextmenu="onContextMenu"
    @wheel="onWheel"
  >
    <span class="glyph">账</span>
  </div>
</template>

<style scoped>
.ball {
  width: 56px;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: radial-gradient(circle at 32% 28%, #4a6fa5, #2b3d5c 70%);
  color: #f6e6b8;
  box-shadow:
    0 2px 10px rgba(0, 0, 0, 0.35),
    inset 0 1px 0 rgba(255, 255, 255, 0.18);
  user-select: none;
  cursor: grab;
  /* 拖动时不要有过渡，否则球会追着手指慢半拍 */
  transition: box-shadow 0.15s ease-out;
}

.ball.dragging {
  cursor: grabbing;
  box-shadow:
    0 6px 18px rgba(0, 0, 0, 0.45),
    inset 0 1px 0 rgba(255, 255, 255, 0.18);
}

.glyph {
  font-size: 20px;
  font-weight: 600;
  font-family: 'Microsoft YaHei', 'PingFang SC', sans-serif;
  pointer-events: none;
}
</style>
