/**
 * 全局常量。
 * 只放"不会随运行状态变化"的值；运行期状态放 Pinia 或数据库。
 */

/** 应用标识，用于 %APPDATA% 目录名、单实例锁 */
export const APP_ID = 'jx3-ledger'

/** 面向用户的程序名（窗口标题、托盘、导出表头等处统一引用；内部目录仍用 APP_ID） */
export const APP_DISPLAY_NAME = '话游-剑三本地账册'

/** 游戏客户端进程名（正式服旗舰端实际进程是 JX3ClientX64.exe；JX3.exe 为旧名兜底） */
export const GAME_PROCESS_NAMES = ['JX3ClientX64.exe', 'JX3.exe'] as const

/** 茗伊插件数据根目录名 */
export const MY_DATA_DIR_NAME = 'MY#DATA'

/** 角色自己的聊天记录目录（角色目录下） */
export const CHAT_LOG_SUBDIR = 'userdata/chat_log'

/** 角色基础信息文件名（GBK 文本，含 uid / name / server） */
export const ROLE_INFO_FILE = 'info.jx3dat'

/** 主窗口默认尺寸 */
export const WINDOW_DEFAULT = { width: 1280, height: 820, minWidth: 1080, minHeight: 700 } as const

/** 左侧导航宽度 */
export const SIDEBAR_WIDTH = 140
