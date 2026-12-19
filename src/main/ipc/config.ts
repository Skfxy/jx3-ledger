import { app, dialog, ipcMain } from 'electron'
import { isAbsolute } from 'node:path'
import { IPC } from '@shared/ipc-channels'
import type { ConfigSummary, GameDirInspection, SaveGameDirResult } from '@shared/types'
import { clearGameDir, readConfig, setGameDir, summarize } from '@main/services/app-config'
import { inspectGameDir, isGameDirAlive } from '@main/services/game-dir'
import { collector } from '@main/services/collector'
import { backfillArchives } from '@main/services/importer'
import { logError } from '@main/services/logger'
import { initDatabase } from '@main/database/runtime'
import { notifyLedgerChanged } from '@main/ipc/ledger'
import { startPresenceWatcher, stopPresenceWatcher } from '@main/ipc/presence'
import { getMainWindow } from '@main/window'

/**
 * 配置域 IPC。
 *
 * 渲染层拿不到路径写权限，只能：读摘要、请主进程弹系统目录框、请主进程检查目录、把结果交回来保存。
 * 入参一律按不可信处理——渲染进程理论上可能被注入，不能假定它传来的是合法对象；
 * 保存时更不信它传来的"校验通过"，自己在主进程里重查一遍。
 */

function baseDir(): string {
  return app.getPath('userData')
}

/**
 * 摘要 + 启动复检（E01-S3）：每次取摘要都 stat 一下配置过的目录，
 * 只 stat 不遍历，成本是两次系统调用；目录没了就让界面挂横幅，但历史账本照旧可看。
 */
function currentSummary(): ConfigSummary {
  const config = readConfig(baseDir())
  const missing = config.gameDir ? !isGameDirAlive(config.gameDir) : false
  const summary = summarize(config, missing)
  return {
    ...summary,
    // 采集状态以运行时为准：配了目录但 watcher 起不来（权限/盘符没了）时不能报"正在监听"
    collectorState: config.gameDir ? collector.collectorState : 'unconfigured'
  }
}

function parseSaveInput(input: unknown): { root: string; label?: string } | null {
  if (typeof input !== 'object' || input === null) return null
  const record = input as Record<string, unknown>
  if (typeof record.root !== 'string') return null
  const label = typeof record.label === 'string' ? record.label : undefined
  return { root: record.root, label }
}

function parsePath(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const path = input.trim()
  return path.length > 0 ? path : null
}

const EMPTY_INSPECTION: GameDirInspection = {
  dataDir: null,
  characterCount: 0,
  recordCount: 0,
  checks: [],
  canSave: false,
  message: '目录不能为空'
}

export function registerConfigIpc(): void {
  ipcMain.handle(IPC.CONFIG_GET, () => currentSummary())

  ipcMain.handle(IPC.CONFIG_PICK_DIRECTORY, async (): Promise<string | null> => {
    const parent = getMainWindow()
    const options: Electron.OpenDialogOptions = {
      title: '选择剑网三安装目录',
      buttonLabel: '用这个目录',
      properties: ['openDirectory']
    }
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0] ?? null
  })

  ipcMain.handle(IPC.CONFIG_INSPECT_DIR, (_event, input: unknown): GameDirInspection => {
    const path = parsePath(input)
    if (!path) return EMPTY_INSPECTION
    return inspectGameDir(path)
  })

  ipcMain.handle(IPC.CONFIG_SAVE_GAME_DIR, (_event, input: unknown): SaveGameDirResult => {
    const parsed = parseSaveInput(input)
    if (!parsed) return { ok: false, error: 'INVALID_ARGUMENT' }

    const root = parsed.root.trim()
    if (!isAbsolute(root)) return { ok: false, error: 'NOT_ABSOLUTE_PATH' }

    // 落盘前重查一遍：渲染层说"通过"不算通过
    const inspection = inspectGameDir(root)
    if (!inspection.canSave) return { ok: false, error: 'VALIDATION_FAILED' }

    const saved = setGameDir(baseDir(), {
      root,
      label: parsed.label,
      dataDir: inspection.dataDir ?? undefined,
      // 五项全过才算"已配置"，任一软性项没过就是"待诊断"
      valid: inspection.checks.every((check) => check.passed)
    })
    if (!saved.ok) {
      // 校验不通过是用户选错目录，属于正常流程；写配置失败才是真的异常
      if (saved.error === 'WRITE_FAILED') {
        logError('config-save', new Error('写入配置失败'), { root })
      }
      return saved
    }

    // 配好目录立刻把库升级成可写，不然用户得重启一次才能开始记账
    initDatabase(true)

    // 目录换了就先把旧 watcher 摘掉再挂新的，绝不允许两套监听同时跑
    if (inspection.dataDir) {
      collector.start(inspection.dataDir, baseDir())
      startPresenceWatcher(inspection.dataDir)
      // 刚配好目录时把历史归档补进来：用户配完就能看到过去的账，而不是从今天开始
      void backfillArchives(inspection.dataDir)
        .then((stats) => {
          if (stats.imported > 0) notifyLedgerChanged()
        })
        .catch((error) => logError('backfill', error))
    } else {
      collector.reset()
    }

    return { ok: true, summary: currentSummary() }
  })

  ipcMain.handle(IPC.CONFIG_CLEAR_GAME_DIR, (): SaveGameDirResult => {
    const cleared = clearGameDir(baseDir())
    if (!cleared.ok) return cleared

    collector.reset()
    stopPresenceWatcher()

    const summary = currentSummary()
    // 清掉目录就退回只读/未创建：不留一个还能写的空库，也别假装还在监听
    initDatabase(summary.configured)
    return { ok: true, summary }
  })
}
