import { app, dialog, ipcMain } from 'electron'
import { isAbsolute } from 'node:path'
import { IPC } from '@shared/ipc-channels'
import type { GameDirInspection, SaveGameDirResult } from '@shared/types'
import {
  addGameDir,
  readConfigSummary,
  removeGameDir,
  updateGameDir
} from '@main/services/app-config'
import { inspectGameDir } from '@main/services/game-dir'
import { initDatabase } from '@main/database/runtime'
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

function parseId(input: unknown): string | null {
  if (typeof input !== 'object' || input === null) return null
  const record = input as Record<string, unknown>
  if (typeof record.id !== 'string') return null
  const id = record.id.trim()
  return id.length > 0 ? id : null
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
  ipcMain.handle(IPC.CONFIG_GET, () => readConfigSummary(baseDir()))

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

    const saved = addGameDir(baseDir(), {
      root,
      label: parsed.label,
      dataDir: inspection.dataDir ?? undefined,
      // 五项全过才算"已配置"，任一软性项没过就是"待诊断"
      valid: inspection.checks.every((check) => check.passed)
    })
    if (!saved.ok) return saved

    // 配好目录立刻把库升级成可写，不然用户得重启一次才能开始记账
    initDatabase(true)
    return { ok: true, summary: readConfigSummary(baseDir()) }
  })

  ipcMain.handle(IPC.CONFIG_UPDATE_GAME_DIR, (_event, input: unknown): SaveGameDirResult => {
    const id = parseId(input)
    if (!id) return { ok: false, error: 'INVALID_ARGUMENT' }

    const record = input as Record<string, unknown>
    const label = typeof record.label === 'string' ? record.label : undefined
    const root = typeof record.root === 'string' ? record.root.trim() : undefined

    let dataDir: string | undefined
    let valid: boolean | undefined
    if (root !== undefined) {
      if (!isAbsolute(root)) return { ok: false, error: 'NOT_ABSOLUTE_PATH' }
      // 换路径同样重新检查，别让"改配置"成为绕过校验的后门
      const inspection = inspectGameDir(root)
      if (!inspection.canSave) return { ok: false, error: 'VALIDATION_FAILED' }
      dataDir = inspection.dataDir ?? undefined
      valid = inspection.checks.every((check) => check.passed)
    }

    const saved = updateGameDir(baseDir(), id, { root, label, dataDir, valid })
    if (!saved.ok) return saved

    initDatabase(true)
    return { ok: true, summary: readConfigSummary(baseDir()) }
  })

  ipcMain.handle(IPC.CONFIG_REMOVE_GAME_DIR, (_event, input: unknown): SaveGameDirResult => {
    const id = parseId(input)
    if (!id) return { ok: false, error: 'INVALID_ARGUMENT' }

    const removed = removeGameDir(baseDir(), id)
    if (!removed.ok) return removed

    const summary = readConfigSummary(baseDir())
    // 删光了就退回只读/未创建：不留一个还能写的空库，也别假装还在监听
    initDatabase(summary.configured)
    return { ok: true, summary }
  })
}
