<script setup lang="ts">
/**
 * 页面骨架：统一标题、说明与占位区。
 * 框架阶段各页面用它占位；M3 实现具体界面时逐步替换内部的 slot。
 */
interface Props {
  title: string
  description: string
  /** 关联的需求编号，如 FR-03-1，便于对照 doc/requirements.md */
  requirement?: string
}

defineProps<Props>()
</script>

<template>
  <section class="page">
    <header class="page-head">
      <div>
        <h2 class="title">{{ title }}</h2>
        <p class="desc">{{ description }}</p>
      </div>
      <el-tag v-if="requirement" size="small" type="info" effect="plain">
        {{ requirement }}
      </el-tag>
    </header>

    <div class="page-body">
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
  gap: 12px;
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

.title {
  margin: 0 0 4px;
  font-size: 18px;
  font-weight: 600;
}

.desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.page-body {
  flex: 1;
  min-height: 240px;
  /* 让子页面能自己撑满（账本表格、空态引导都靠这条对齐高度） */
  display: flex;
  flex-direction: column;
  /* 内容比可视区高时在卡片内部滚，不要溢出到卡片外面 */
  overflow-y: auto;
  padding: 16px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}
</style>
