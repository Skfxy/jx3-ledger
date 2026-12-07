import type { SaveGameDirError } from '@shared/types'

/** 目录保存/修改失败时给用户看的话。主进程只回错误码，文案在这里统一 */
export const GAME_DIR_ERROR_TEXT: Record<SaveGameDirError, string> = {
  INVALID_ARGUMENT: '目录不能为空',
  NOT_ABSOLUTE_PATH: '请选择完整的绝对路径',
  DUPLICATE_ROOT: '这个目录已经配过了',
  VALIDATION_FAILED: '目录没通过检查，请按提示重选或换一个',
  NOT_FOUND: '这条目录配置已经不在了，刷新后重试',
  WRITE_FAILED: '配置写入失败，请检查数据目录权限'
}
