import { ipcMain, shell } from 'electron'
import { IPC } from '@shared/ipc-channels'
import { collectAppInfo } from '@main/window'

/**
 * 应用级 IPC。
 *
 * 这里只放"不依赖业务"的能力：读环境信息、打开路径。
 * 业务 handler（角色、账本、设置）在各自领域文件里注册，由 ipc/index.ts 汇总。
 */
export function registerAppIpc(): void {
  ipcMain.handle(IPC.APP_GET_INFO, () => collectAppInfo())

  // 只允许打开已存在的绝对路径，避免被渲染进程当成任意命令执行入口
  ipcMain.handle(IPC.APP_OPEN_PATH, async (_event, target: unknown) => {
    if (typeof target !== 'string' || target.length === 0) {
      return { ok: false, error: 'INVALID_ARGUMENT' }
    }
    const error = await shell.openPath(target)
    return error ? { ok: false, error } : { ok: true }
  })
}
