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
  /** 开机自启：读取系统真实状态 */
  APP_LAUNCH_GET: 'app:launch-get',
  /** 开机自启：开启 / 关闭 */
  APP_LAUNCH_SET: 'app:launch-set',

  /** 配置：读取当前配置摘要（是否已配置、目录列表） */
  CONFIG_GET: 'config:get',
  /** 配置：弹出系统目录选择框，返回用户选中的路径 */
  CONFIG_PICK_DIRECTORY: 'config:pick-directory',
  /** 配置：检查一个目录（定位 MY#DATA + 五项校验），不落盘 */
  CONFIG_INSPECT_DIR: 'config:inspect-dir',
  /** 配置：保存（或覆盖）唯一的游戏目录 */
  CONFIG_SAVE_GAME_DIR: 'config:save-game-dir',
  /** 配置：清除游戏目录配置 */
  CONFIG_CLEAR_GAME_DIR: 'config:clear-game-dir',

  /** 报告：生成环境检测报告（只读游戏目录，写到应用自己的 reports 目录） */
  REPORT_GENERATE: 'report:generate',

  /** 账本：列表（raids 与 characters 已 join） */
  LEDGER_LIST: 'ledger:list',
  /** 账本：带筛选/排序/分页的查询（E02-S2） */
  LEDGER_QUERY: 'ledger:query',
  /** 账本：汇总（只算未排除的场次） */
  LEDGER_SUMMARY: 'ledger:summary',
  /** 账本：数据发生变化（主进程 → 渲染进程，导入或补偿完成后推） */
  LEDGER_CHANGED: 'ledger:changed',
  /** 账本：自动识别成功新建一条账册（主进程 → 主窗口应用内提示） */
  LEDGER_AUTO_RECORDED: 'ledger:auto-recorded',
  /** 账本：自动识别成功，通知置顶提示条显示文字（主进程 → 提示条窗口） */
  LEDGER_AUTO_RECORDED_TOAST: 'ledger:auto-recorded-toast',
  /** 账本：自动识别成功，通知主窗口播放提示音（主进程 → 渲染进程） */
  LEDGER_PLAY_NOTIFY_SOUND: 'ledger:play-notify-sound',
  /** 置顶提示条：点击后打开对应场次详情 */
  NOTIFY_TOAST_OPEN_RAID: 'notify-toast:open-raid',
  /** 账本：一场副本的明细（掉落 + 收支），拆分对话框用 */
  LEDGER_RAID_DETAILS: 'ledger:raid-details',
  /** 账本：场次详情页（标题 + 指标 + 收支 + 聊天来源时间线） */
  LEDGER_RAID_DETAIL: 'ledger:raid-detail',
  /** 诊断：聊天记账流水线计数（只读） */
  DIAGNOSTICS_CHATLOG: 'diagnostics:chatlog',
  /** 账本：一场里本角色买下的东西（支出下钻，E02-S3） */
  LEDGER_RAID_EXPENSES: 'ledger:raid-expenses',
  /** 账本：合并两场 */
  LEDGER_MERGE: 'ledger:merge',
  /** 账本：行内改收入/支出（E02-S4） */
  LEDGER_ADJUST: 'ledger:adjust',
  /** 账本：从一场里拆出所选明细 */
  LEDGER_SPLIT: 'ledger:split',
  /** 账本：撤销一次改账 */
  LEDGER_UNDO: 'ledger:undo',
  /** 账本：最近的操作记录 */
  LEDGER_RECENT_EDITS: 'ledger:recent-edits',
  /** 账本：人工记一笔（E02-S5） */
  LEDGER_MANUAL_CREATE: 'ledger:manual-create',

  /** 角色：档案 + 各自的场次与收支 */
  CHARACTER_LIST: 'character:list',
  /** 角色：心法还没确认过的（E02-S6） */
  CHARACTER_SCHOOL_PENDING: 'character:school-pending',
  /** 角色：写心法并置「已确认」（E02-S6） */
  CHARACTER_SCHOOL_SET: 'character:school-set',
  /** 角色：更新背包金币 */
  CHARACTER_GOLD_SET: 'character:gold-set',
  /** 角色：切换是否计入背包金币合计 */
  CHARACTER_GOLD_INCLUDED_SET: 'character:gold-included-set',
  /** 统计：总览 + 按副本 / 按角色 / 按月 */
  STATS_OVERVIEW: 'stats:overview',

  /** 导出：把当前筛选与排序的结果写成 CSV / Excel / 图片 */
  LEDGER_EXPORT: 'ledger:export',

  /** 日志：渲染层上报错误到主进程落盘 */
  LOG_REPORT: 'log:report',
  /** 日志：取日志目录与最近文件 */
  LOG_GET_INFO: 'log:get-info',

  /** 窗口：最小化 */
  WINDOW_MINIMIZE: 'window:minimize',
  /** 窗口：最大化 / 还原切换 */
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  /** 窗口：关闭 */
  WINDOW_CLOSE: 'window:close',

  /** 悬浮球：取状态（开关 + 位置） */
  FLOATBALL_GET: 'float-ball:get',
  /** 悬浮球：开 / 关，立即生效 */
  FLOATBALL_SET_ENABLED: 'float-ball:set-enabled',
  /** 悬浮球：拖动到屏幕绝对坐标（DIP），只传位置不传尺寸 */
  FLOATBALL_MOVE: 'float-ball:move',
  /** 悬浮球：单击 → 显示 / 隐藏主窗口 */
  FLOATBALL_CLICK: 'float-ball:click',
  /** 悬浮球：右键菜单 */
  FLOATBALL_MENU: 'float-ball:menu',

  /** 当前登录角色：读一次 */
  PRESENCE_CURRENT: 'presence:current',
  /** 当前登录角色变化（主进程 → 渲染进程） */
  PRESENCE_CHANGED: 'presence:changed',

  /** 导航：主进程要求渲染层跳到某个路由（托盘菜单用） */
  NAV_GO: 'nav:go'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
