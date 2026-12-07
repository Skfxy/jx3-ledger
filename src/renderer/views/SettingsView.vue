<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAppStore } from '@renderer/stores/app'
import PageShell from '@renderer/components/PageShell.vue'
import GameDirDialog from '@renderer/components/GameDirDialog.vue'
import { GAME_DIR_ERROR_TEXT } from '@renderer/utils/game-dir-messages'
import type { DatabaseStatus, GameDir } from '@shared/types'

const appStore = useAppStore()
const router = useRouter()

/** 添加/修改弹窗：editing 为 null 表示"添加" */
const dialogVisible = ref(false)
const editing = ref<GameDir | null>(null)

function openCreate(): void {
  editing.value = null
  dialogVisible.value = true
}

function openEdit(dir: GameDir): void {
  editing.value = dir
  dialogVisible.value = true
}

/** 删除只动配置，历史账本一行不碰，所以文案要把这点说清楚 */
async function removeDir(dir: GameDir): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除后「${dir.label}」不再被监听，历史账本不受影响。`,
      '删除游戏目录',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }

  const result = await appStore.removeGameDir(dir.id)
  if (result.ok) {
    ElMessage.success('已删除')
  } else {
    ElMessage.error(GAME_DIR_ERROR_TEXT[result.error])
  }
}

/** 数据库状态的人话版本：未配置时"未创建"不是错误，别红着脸吓人 */
function describeDatabase(status: DatabaseStatus): string {
  switch (status.state) {
    case 'ready':
      return '已就绪'
    case 'readonly':
      return '只读打开（未配置游戏目录，历史账本仍可查看）'
    case 'absent':
      return '未创建（还没配过游戏目录）'
    default:
      return `不可用：${status.error ?? '未知原因'}`
  }
}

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
    { label: '数据库', value: describeDatabase(info.database) }
  ]
})

const databaseError = computed(() =>
  appStore.appInfo?.database.state === 'error'
    ? (appStore.appInfo.database.error ?? '未知原因')
    : null
)

function goSetup(): void {
  void router.push({ name: 'setup' })
}
</script>

<template>
  <PageShell
    title="设置"
    description="游戏目录管理、人数阈值、系统收支开关、开机自启、数据目录与备份。当前已接入游戏目录配置（E01-S1）。"
    requirement="FR-00 / FR-08"
  >
    <section class="block">
      <div class="block-head">
        <h3 class="block-title">游戏目录</h3>
        <el-button size="small" type="primary" plain @click="openCreate">添加目录</el-button>
      </div>

      <el-alert
        v-if="!appStore.configured"
        class="tip"
        type="warning"
        :closable="false"
        show-icon
        title="还没有配置游戏目录"
      >
        <template #default>
          <div class="alert-body">
            <span>没配目录之前采集层不会启动，工具不会自动记账；历史账本不受影响。</span>
            <el-button type="primary" link @click="goSetup">去配置</el-button>
          </div>
        </template>
      </el-alert>

      <el-table
        v-else
        :data="appStore.config?.gameDirs ?? []"
        size="small"
        class="dirs"
        empty-text="还没有目录"
      >
        <el-table-column prop="label" label="名称" width="120" />
        <el-table-column prop="root" label="目录" show-overflow-tooltip />
        <el-table-column label="MY#DATA" width="240" show-overflow-tooltip>
          <template #default="{ row }">{{ row.dataDir ?? '未定位' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag size="small" :type="row.valid ? 'success' : 'warning'" effect="plain">
              {{ row.valid ? '已配置' : '待诊断' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="130">
          <template #default="{ row }">
            <el-button link type="primary" @click="openEdit(row as GameDir)">修改</el-button>
            <el-button link type="danger" @click="removeDir(row as GameDir)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <p class="note">
        目录检查只读不写：定位 MY#DATA、看角色目录与记录文件是否齐；只有软性项没过时标「待诊断」，仍可正常保存。
      </p>
    </section>

    <section class="block">
      <h3 class="block-title">运行环境</h3>
      <el-descriptions :column="1" border size="small" class="info">
        <el-descriptions-item v-for="row in infoRows" :key="row.label" :label="row.label">
          <span class="selectable">{{ row.value }}</span>
        </el-descriptions-item>
        <el-descriptions-item v-if="infoRows.length === 0" label="运行环境">读取中…</el-descriptions-item>
      </el-descriptions>

      <el-alert
        v-if="databaseError"
        class="tip"
        type="error"
        :closable="false"
        show-icon
        title="本地数据库不可用"
        :description="databaseError"
      />
    </section>

    <GameDirDialog v-model="dialogVisible" :dir="editing" />
  </PageShell>
</template>

<style scoped>
.block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 760px;
  margin-bottom: 24px;
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.block-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.dirs,
.info {
  max-width: 760px;
}

.tip {
  max-width: 760px;
}

.alert-body {
  display: flex;
  align-items: center;
  gap: 8px;
}

.note {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}
</style>
