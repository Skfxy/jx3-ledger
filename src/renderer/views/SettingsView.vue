<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import dayjs from 'dayjs'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAppStore } from '@renderer/stores/app'
import PageShell from '@renderer/components/PageShell.vue'
import GameDirDialog from '@renderer/components/GameDirDialog.vue'
import { GAME_DIR_ERROR_TEXT } from '@renderer/utils/game-dir-messages'
import type {
  ChatlogDiagnostics,
  DatabaseStatus,
  EnvReportResult,
  ErrorLogInfo,
  GameDir
} from '@shared/types'

type ReportOk = Extract<EnvReportResult, { ok: true }>

const appStore = useAppStore()
const router = useRouter()

/** 设置目录弹窗：editing 为当前配置（没有就是首次设置） */
const dialogVisible = ref(false)
const editing = ref<GameDir | null>(null)

/** 环境检测报告：生成一次留在页面上，方便复制路径或整段贴出来 */
const reportLoading = ref(false)
const report = ref<ReportOk | null>(null)
const reportError = ref<string | null>(null)
const reportExpanded = ref(false)

async function runReport(): Promise<void> {
  reportLoading.value = true
  reportError.value = null
  try {
    const result = await appStore.generateEnvReport()
    if (result.ok) {
      report.value = result
    } else {
      reportError.value = result.error
    }
  } catch (error) {
    reportError.value = error instanceof Error ? error.message : String(error)
  } finally {
    reportLoading.value = false
  }
}

/** 报告目录由主进程给，这里只负责把这个路径交给系统打开 */
async function openReportFolder(): Promise<void> {
  if (!report.value) return
  const path = report.value.path
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  const folder = cut > 0 ? path.slice(0, cut) : path
  const result = await window.electronAPI.app.openPath(folder)
  if (!result.ok) ElMessage.error(`打开目录失败：${result.error ?? '未知原因'}`)
}

async function copyReport(): Promise<void> {
  if (!report.value) return
  try {
    await navigator.clipboard.writeText(report.value.text)
    ElMessage.success('报告全文已复制')
  } catch {
    ElMessage.error('复制失败，请打开文件后手动复制')
  }
}

/** 错误日志：只读目录信息，路径要能一眼复制走 */
const logInfo = ref<ErrorLogInfo | null>(null)

async function loadLogInfo(): Promise<void> {
  try {
    logInfo.value = await window.electronAPI.log.getInfo()
  } catch (error) {
    console.error('[log] 读取日志信息失败', error)
  }
}

async function openLogFolder(): Promise<void> {
  const dir = logInfo.value?.dir
  if (!dir) return
  const result = await window.electronAPI.app.openPath(dir)
  if (!result.ok) ElMessage.error(`打开目录失败：${result.error ?? '未知原因'}`)
}

async function copyLogDir(): Promise<void> {
  const dir = logInfo.value?.dir
  if (!dir) return
  try {
    await navigator.clipboard.writeText(dir)
    ElMessage.success('日志目录已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

/**
 * 数据目录：真机测试的头号困惑是「在安装目录里找不到 tmp / sources / logs」。
 * 与其在文档里解释，不如把路径和入口摆到界面上。
 */
const dataDirPath = computed(() => appStore.appInfo?.userDataPath ?? null)

const subdirRows = [
  { name: 'logs\\', desc: '错误日志，按天一个文件，保留 14 天' },
  { name: 'reports\\', desc: '环境检测报告' },
  { name: 'tmp\\', desc: '抓到的记录快照（打本之后才会有文件）' },
  { name: 'sources\\', desc: '归档源文件留档，按内容哈希命名' }
]

async function openDataFolder(): Promise<void> {
  const dir = dataDirPath.value
  if (!dir) return
  const result = await window.electronAPI.app.openPath(dir)
  if (!result.ok) ElMessage.error(`打开目录失败：${result.error ?? '未知原因'}`)
}

async function copyDataDir(): Promise<void> {
  const dir = dataDirPath.value
  if (!dir) return
  try {
    await navigator.clipboard.writeText(dir)
    ElMessage.success('数据目录已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

function logSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function openDialog(): void {
  editing.value = appStore.config?.gameDir ?? null
  dialogVisible.value = true
}

/** 清除只动配置，历史账本一行不碰，所以文案要把这点说清楚 */
async function clearDir(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '清除后工具不再监听游戏目录，历史账本不受影响。',
      '清除游戏目录',
      { type: 'warning', confirmButtonText: '清除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }

  const result = await appStore.clearGameDir()
  if (result.ok) {
    ElMessage.success('已清除')
  } else {
    ElMessage.error(GAME_DIR_ERROR_TEXT[result.error])
  }
}

/** 采集层状态：watcher 是否真的挂上了，不能只看"配过目录" */
function describeCollector(state: string): string {
  switch (state) {
    case 'watching':
      return '监听中'
    case 'idle':
      return '待机（未监听）'
    case 'raid_active':
      return '正在记账'
    default:
      return '未配置'
  }
}

/** 数据库状态的人话版本：未配置时"未创建"不是错误，别红着脸吓人 */function describeDatabase(status: DatabaseStatus): string {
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

/** 开机自启：状态由主进程从系统回读，这里只负责展示与触发 */
const launchLoading = ref(false)

const launchNote = computed(() => {
  const settings = appStore.launchSettings
  if (!settings) return '读取中…'
  if (!settings.supported) return settings.reason ?? '当前环境不支持开机自启'
  if (settings.reason) return settings.reason
  return settings.openAtLogin ? '开机后会静默进托盘，不弹窗' : '开机后需要手动启动'
})

async function onLaunchToggle(value: string | number | boolean): Promise<void> {
  const enabled = Boolean(value)
  launchLoading.value = true
  try {
    const result = await appStore.setLaunchAtLogin(enabled)
    if (result.reason) ElMessage.warning(result.reason)
    else ElMessage.success(enabled ? '已开启开机自启' : '已关闭开机自启')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
    await appStore.loadLaunchSettings()
  } finally {
    launchLoading.value = false
  }
}

/**
 * 悬浮球（E05-S3）：开关状态由主进程持有，这里只做展示与转发。
 * 找不到球窗口时（比如窗口被系统关掉）主进程会重建，渲染层不用管。
 */
const floatBallLoading = ref(false)
const floatBallEnabled = ref(false)

async function loadFloatBall(): Promise<void> {
  try {
    const state = await window.electronAPI.floatBall.get()
    floatBallEnabled.value = state.enabled
  } catch {
    // 读不到就当关着，不打扰用户
  }
}

async function onFloatBallToggle(value: string | number | boolean): Promise<void> {
  const enabled = Boolean(value)
  floatBallLoading.value = true
  try {
    const state = await window.electronAPI.floatBall.setEnabled(enabled)
    floatBallEnabled.value = state.enabled
    ElMessage.success(state.enabled ? '悬浮球已显示' : '悬浮球已隐藏')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
    await loadFloatBall()
  } finally {
    floatBallLoading.value = false
  }
}

/** 聊天记账流水线诊断：只读计数，回答「这一场为什么没记上」 */
const chatlogDiag = ref<ChatlogDiagnostics | null>(null)

async function loadChatlogDiag(): Promise<void> {
  try {
    chatlogDiag.value = await window.electronAPI.diagnostics.chatlog()
  } catch (error) {
    console.error('[diagnostics] 读取聊天记账诊断失败', error)
  }
}

const skipReasonText: Record<string, string> = {
  buffered: '已缓存等结算',
  'no-session': '不在场次内',
  'no-pending': '没有待结算信号',
  'too-late': '到账超出等待窗口',
  'name-only': '只看到副本名',
  'no-db': '数据库未就绪',
  'already-settled': '本场已结算',
  'tail-expired': '结算后尾巴窗口已过',
  'no-raid': '找不到对应场次',
  'zero-gold': '金额为 0'
}

const chatlogDiagRows = computed(() => {
  const diag = chatlogDiag.value
  if (!diag) return []
  return [
    { label: '监听状态', value: diag.running ? '运行中' : '未启动（未配置游戏目录或已停止）' },
    { label: '轮询 / 事件唤醒', value: `${diag.polls} 次 / ${diag.watchWakes} 次` },
    { label: '读取文件 / 消息行', value: `${diag.filesRead} 个 / ${diag.rowsRead} 行` },
    { label: '识别信号 / 已落账', value: `${diag.signals} 条 / ${diag.applied} 次` },
    { label: '读取期间文件变动重试', value: `${diag.unstable} 次` },
    {
      label: '跳过原因',
      value:
        Object.keys(diag.skippedByReason).length === 0
          ? '无'
          : Object.entries(diag.skippedByReason)
              .map(([reason, count]) => `${skipReasonText[reason] ?? reason} × ${count}`)
              .join('，')
    },
    { label: '最近一次信号', value: diag.lastSignalAt ? dayjs(diag.lastSignalAt).format('MM-DD HH:mm:ss') : '还没有' },
    {
      label: '最近一次错误',
      value: diag.lastError
        ? `${diag.lastErrorAt ? dayjs(diag.lastErrorAt).format('MM-DD HH:mm:ss') + ' · ' : ''}${diag.lastError}`
        : '无'
    }
  ]
})

onMounted(() => {
  void loadLogInfo()
  void loadChatlogDiag()
  void appStore.loadLaunchSettings()
  void loadFloatBall()
})
</script>

<template>
  <PageShell
    title="设置"
    description="游戏目录管理、人数阈值、系统收支开关、开机自启、数据目录与备份。当前已接入游戏目录配置（E01-S1）。"
  >
    <section class="block">
      <div class="block-head">
        <h3 class="block-title">游戏目录</h3>
        <el-button v-if="!appStore.configured" size="small" type="primary" plain @click="openDialog">
          设置目录
        </el-button>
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

      <template v-else-if="appStore.config?.gameDir">
        <el-descriptions :column="1" border size="small" class="dir-info">
          <el-descriptions-item label="名称">
            {{ appStore.config.gameDir.label }}
          </el-descriptions-item>
          <el-descriptions-item label="目录">
            <span class="selectable">{{ appStore.config.gameDir.root }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="MY#DATA">
            <span class="selectable">{{ appStore.config.gameDir.dataDir ?? '未定位' }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag
              size="small"
              :type="appStore.config.missing ? 'danger' : appStore.config.gameDir.valid ? 'success' : 'warning'"
              effect="plain"
            >
              {{
                appStore.config.missing
                  ? '目录已失效'
                  : appStore.config.gameDir.valid
                    ? '已配置'
                    : '待诊断'
              }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="采集">
            {{ describeCollector(appStore.collectorState) }}
          </el-descriptions-item>
        </el-descriptions>

        <div class="dir-actions">
          <el-button size="small" @click="openDialog">修改</el-button>
          <el-button size="small" type="danger" plain @click="clearDir">清除配置</el-button>
        </div>
      </template>

      <p class="note">
        只支持正式服单客户端（旗舰 / 无界），不含怀旧服。检查只读目录、不写不改；只有软性项没过时标「待诊断」，仍可正常保存。
      </p>
    </section>

    <section class="block">
      <div class="block-head">
        <h3 class="block-title">环境检测</h3>
        <el-button
          size="small"
          type="primary"
          plain
          :loading="reportLoading"
          :disabled="!appStore.configured"
          @click="runReport"
        >
          生成报告
        </el-button>
      </div>

      <p class="note">
        导出目录树、角色目录命名、文件大小、写入频率与样本字段清单，用来回填
        <code>doc/data-format.md</code> 里的六项未知。只读游戏目录，报告写到应用数据目录。
        游戏正在记账时会额外采样 8 秒写入频率。
      </p>

      <el-alert
        v-if="reportError"
        class="tip"
        type="error"
        :closable="false"
        show-icon
        :title="reportError"
      />

      <template v-if="report">
        <el-descriptions :column="1" border size="small" class="dir-info">
          <el-descriptions-item label="报告文件">
            <span class="selectable">{{ report.path }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="内容摘要">{{ report.summary }}</el-descriptions-item>
          <el-descriptions-item label="耗时">{{ report.durationMs }} ms</el-descriptions-item>
        </el-descriptions>

        <div class="dir-actions">
          <el-button size="small" @click="openReportFolder">打开所在文件夹</el-button>
          <el-button size="small" @click="copyReport">复制全文</el-button>
          <el-button size="small" link @click="reportExpanded = !reportExpanded">
            {{ reportExpanded ? '收起全文' : '查看全文' }}
          </el-button>
        </div>

        <pre v-if="reportExpanded" class="report-text">{{ report.text }}</pre>
      </template>
    </section>

    <section class="block">
      <div class="block-head">
        <h3 class="block-title">启动与托盘</h3>
      </div>

      <p class="note">
        关掉主窗口只是收进托盘，进程、文件监听和游戏检测都继续跑。要真正退出，用托盘图标右键菜单里的「退出」。
      </p>

      <div class="launch-row">
        <div class="launch-text">
          <span class="launch-label">开机自启</span>
          <span class="note">{{ launchNote }}</span>
        </div>
        <el-switch
          data-testid="launch-switch"
          :model-value="appStore.launchSettings?.openAtLogin ?? false"
          :disabled="!appStore.launchSettings?.supported || launchLoading"
          :loading="launchLoading"
          @change="onLaunchToggle"
        />
      </div>

      <div class="launch-row">
        <div class="launch-text">
          <span class="launch-label">桌面悬浮球</span>
          <span class="note">
            打在游戏边上，单击显示 / 隐藏账本，右键出菜单。快捷键 Ctrl + Alt + J 同样可叫出账本。
          </span>
        </div>
        <el-switch
          data-testid="float-ball-switch"
          :model-value="floatBallEnabled"
          :loading="floatBallLoading"
          @change="onFloatBallToggle"
        />
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <h3 class="block-title">数据目录</h3>
        <div class="dir-actions">
          <el-button size="small" :disabled="!dataDirPath" @click="openDataFolder">打开数据目录</el-button>
          <el-button size="small" :disabled="!dataDirPath" @click="copyDataDir">复制路径</el-button>
        </div>
      </div>

      <p class="note">
        打包版数据默认存放在安装目录下的 <code>data</code> 文件夹；安装目录不可写时会回退到系统用户目录。卸载程序时默认保留该数据目录，避免误删历史账本。
      </p>

      <el-descriptions :column="1" border size="small" class="dir-info">
        <el-descriptions-item label="目录">
          <span class="selectable">{{ dataDirPath ?? '读取中…' }}</span>
        </el-descriptions-item>
      </el-descriptions>

      <div class="subdir-list">
        <div v-for="row in subdirRows" :key="row.name" class="subdir-row">
          <span class="subdir-name">{{ row.name }}</span>
          <span class="note">{{ row.desc }}</span>
        </div>
      </div>
    </section>

    <section class="block">
      <div class="block-head">
        <h3 class="block-title">聊天记账流水线</h3>
        <el-button size="small" @click="loadChatlogDiag">刷新</el-button>
      </div>

      <p class="note">
        只读计数：轮询与事件唤醒次数、读了多少消息、识别到多少信号、为什么跳过。遇到「这一场没记上」先看这里。
      </p>

      <el-descriptions :column="1" border size="small" class="dir-info">
        <el-descriptions-item v-for="row in chatlogDiagRows" :key="row.label" :label="row.label">
          <span class="selectable">{{ row.value }}</span>
        </el-descriptions-item>
        <el-descriptions-item v-if="chatlogDiagRows.length === 0" label="状态">读取中…</el-descriptions-item>
      </el-descriptions>
    </section>

    <section class="block">
      <div class="block-head">
        <h3 class="block-title">错误日志</h3>
        <div class="dir-actions">
          <el-button size="small" @click="loadLogInfo">刷新</el-button>
          <el-button size="small" :disabled="!logInfo?.dir" @click="openLogFolder">打开文件夹</el-button>
          <el-button size="small" :disabled="!logInfo?.dir" @click="copyLogDir">复制路径</el-button>
        </div>
      </div>

      <p class="note">
        任何一步失败（配置写不进去、监听中断、报告生成失败、界面异常）都会把现场写进日志。
        遇到问题把目录里的文件发我，比描述现象有用得多。按天一个文件，保留 14 天。
      </p>

      <el-descriptions :column="1" border size="small" class="dir-info">
        <el-descriptions-item label="目录">
          <span class="selectable">{{ logInfo?.dir ?? '日志未初始化' }}</span>
        </el-descriptions-item>
      </el-descriptions>

      <div v-if="logInfo?.files.length" class="log-list">
        <div v-for="file in logInfo.files" :key="file.path" class="log-row">
          <span class="selectable">{{ file.name }}</span>
          <span class="note">{{ logSize(file.size) }} · {{ dayjs(file.mtimeMs).format('MM-DD HH:mm') }}</span>
        </div>
      </div>
      <p v-else class="note">暂时没有错误日志——这是好事。</p>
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

.dir-info {
  max-width: 760px;
}

.dir-actions {
  display: flex;
  gap: 8px;
}

.tip {
  max-width: 760px;
}

.launch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  max-width: 760px;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}

.launch-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.launch-label {
  font-size: 13px;
  color: var(--el-text-color-primary);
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
  line-height: 1.6;
}

.log-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 760px;
}

.subdir-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 760px;
}

.subdir-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
}

.subdir-name {
  width: 74px;
  flex: none;
  font-family: Consolas, 'Courier New', monospace;
  color: var(--el-text-color-regular);
}

.log-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.report-text {  max-height: 420px;
  overflow: auto;
  margin: 0;
  padding: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
  font-family: var(--el-font-family-mono, Consolas, monospace);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
