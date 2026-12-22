<script setup lang="ts">
/**
 * 页面骨架：统一标题、说明与内容卡片。
 */
interface Props {
  title: string
  description: string
  /** 标题上方的小号引导文字，例如「个人账本」 */
  eyebrow?: string
  /** 内容区不再套白卡：由页面自己排卡片（账本页的指标卡 + 明细面板） */
  bare?: boolean
}

defineProps<Props>()
</script>

<template>
  <section class="page">
    <header class="page-head">
      <div>
        <div v-if="eyebrow" class="eyebrow">{{ eyebrow }}</div>
        <h2 class="title">{{ title }}</h2>
        <p class="desc">{{ description }}</p>
      </div>
    </header>

    <div class="page-body" :class="{ 'is-bare': bare }">
      <slot>
        <el-empty description="框架已就位，功能待实现" :image-size="96" />
      </slot>
    </div>
  </section>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  /* 用 flex 撑满而不是 height:100%：父级是 flex 容器时后者拿不到确定高度 */
  flex: 1;
  min-height: 0;
}

.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.eyebrow {
  margin-bottom: 3px;
  color: var(--app-primary);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.6px;
}

.title {
  margin: 0 0 4px;
  font-size: 25px;
  font-weight: 800;
  letter-spacing: -0.4px;
  line-height: 1.3;
  color: var(--app-text);
}

.desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--app-text-2);
}

.page-body {
  flex: 1;
  min-height: 240px;
  /* 让子页面能自己撑满（账本表格、空态引导都靠这条对齐高度） */
  display: flex;
  flex-direction: column;
  /* 内容比可视区高时在卡片内部滚，不要溢出到卡片外面 */
  overflow-y: auto;
  padding: 16px 18px;
  border: 1px solid var(--app-line);
  border-radius: 18px;
  background: var(--app-card);
  box-shadow: var(--app-shadow-card);
}

.page-body.is-bare {
  min-height: 0;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  overflow: visible;
}
</style>