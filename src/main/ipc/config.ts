import { app, dialog, ipcMain } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type { SaveGameDirResult } from '@shared/types'
import { addGameDir, readConfigSummary } from '@main/services/app-config'
import { initDatabase } from '@main/database/runtime'
import { getMainWindow } from '@main/window'

/**
 * 配置域 IPC。
 *
 * 渲染层拿不到路径写权限，只能：读摘要、请主进程弹系统目录框、把选中的路径交回来保存。
 * 入参一律按不可信处理——渲染进程理论上可能被注入，不能假定它传来的是合法对象。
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

  ipcMain.handle(IPC.CONFIG_SAVE_GAME_DIR, (_event, input: unknown): SaveGameDirResult => {
    const parsed = parseSaveInput(input)
    if (!parsed) return { ok: false, error: 'INVALID_ARGUMENT' }

    const saved = addGameDir(baseDir(), parsed)
    if (!saved.ok) return saved

    // 配好目录立刻把库升级成可写，不然用户得重启一次才能开始记账
    initDatabase(true)
    return { ok: true, summary: readConfigSummary(baseDir()) }
  })
}
