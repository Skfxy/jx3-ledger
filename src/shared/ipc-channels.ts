/**
 * IPC 频道常量。
 *
 * 规则：
 * - 一个频道只做一件事，名字用 `域:动作` 的格式
 * - 主进程 handler 与 preload 都从这里引用，避免字符串写错
 * - 新增频道必须同时在 preload 里显式暴露，禁止透传任意 channel
 */
export const IPC = {
  /** 应用信息（版本、运行环境、数据目录） */
  APP_GET_INFO: 'app:get-info',
  /** 打开外部链接 / 目录（后续用于"打开源文件所在目录"） */
  APP_OPEN_PATH: 'app:open-path',

  /** 窗口：最小化 */
  WINDOW_MINIMIZE: 'window:minimize',
  /** 窗口：最大化 / 还原切换 */
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  /** 窗口：关闭 */
  WINDOW_CLOSE: 'window:close'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
