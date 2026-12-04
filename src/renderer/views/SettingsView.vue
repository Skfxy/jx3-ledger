<script setup lang="ts">
import { computed } from 'vue'
import { useAppStore } from '@renderer/stores/app'
import PageShell from '@renderer/components/PageShell.vue'

const appStore = useAppStore()

/** 这一屏同时充当"IPC 链路是否打通"的验证点 */
const infoRows = computed(() => {
  const info = appStore.appInfo
  if (!info) return []
  return [
    { label: '应用版本', value: info.version },
    { label: 'Electron', value: info.electron },
    { label: 'Chromium', value: info.chrome },
    { label: 'Node', value: info.node },
    { label: '平台', value: `${info.platform} / ${info.arch}` },
    { label: '数据目录', value: info.userDataPath },
    {
      label: '数据库',
      value: info.database.ready ? '已就绪' : `不可用：${info.database.error ?? '未知原因'}`
    }
  ]
})
</script>

<template>
  <PageShell
    title="设置"
    description="游戏目录管理、人数阈值、系统收支开关、开机自启、数据目录与备份。当前仅展示运行环境，配置项待 FR-00 / FR-08 实现。"
    requirement="FR-00 / FR-08"
  >
    <el-descriptions :column="1" border size="small" class="info">
      <el-descriptions-item v-for="row in infoRows" :key="row.label" :label="row.label">
        <span class="selectable">{{ row.value }}</span>
      </el-descriptions-item>
      <el-descriptions-item v-if="infoRows.length === 0" label="运行环境">
        读取中…
      </el-descriptions-item>
    </el-descriptions>

    <el-alert
      v-if="appStore.appInfo && !appStore.appInfo.database.ready"
      class="tip"
      type="error"
      :closable="false"
      show-icon
      title="本地数据库不可用"
      :description="appStore.appInfo.database.error ?? '未知原因'"
    />

    <el-alert
      class="tip"
      type="info"
      :closable="false"
      show-icon
      title="采集层当前未启动"
      description="按 FR-00，必须先由用户显式指定游戏目录并通过校验，采集层才会开始监听。"
    />
  </PageShell>
</template>

<style scoped>
.info {
  max-width: 720px;
}

.tip {
  margin-top: 16px;
  max-width: 720px;
}
</style>
