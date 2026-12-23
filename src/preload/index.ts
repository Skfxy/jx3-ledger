import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc-channels'
import type {
  AppInfo,
  AutoRecordedPayload,
  CharacterGoldResult,
  CharacterRow,
  CharacterSchoolResult,
  ChatlogDiagnostics,
  ConfigSummary,
  CurrentRoleInfo,
  EnvReportResult,
  EditLogEntry,
  EditResult,
  ErrorLogInfo,
  ErrorReportInput,
  ExportRequest,
  ExportResult,
  FloatBallState,
  GameDirInspection,
  LaunchSettings,
  LedgerRowData,
  LedgerSummary,
  ManualRaidInput,
  ManualRaidResult,
  PendingCharacter,
  RaidDetailData,
  RaidDetailRow,
  RaidExpenses,
  RaidFilter,
  RaidPage,
  SaveGameDirResult,
  StatisticsData
} from '@shared/types'

/**
 * 渲染进程唯一可见的桥。
 *
 * 铁律：这里只暴露"具体方法"，不暴露 ipcRenderer 本身，
 * 也不提供 invoke(channel, ...) 这类万能入口。
 */

// 主窗口刚加载完就自动记账时，渲染层可能还没注册监听：先缓存一次播放请求
let notifySoundHandler: (() => void) | null = null
let pendingNotifySound = false
ipcRenderer.on(IPC.LEDGER_PLAY_NOTIFY_SOUND, () => {
  if (notifySoundHandler) notifySoundHandler()
  else pendingNotifySound = true
})

// 提示条窗口刚创建时路由组件可能还没挂载，同样缓存最后一次载荷
let toastHandler: ((payload: AutoRecordedPayload) => void) | null = null
let pendingToastPayload: AutoRecordedPayload | null = null
ipcRenderer.on(IPC.LEDGER_AUTO_RECORDED_TOAST, (_event, payload: AutoRecordedPayload) => {
  if (toastHandler) toastHandler(payload)
  else pendingToastPayload = payload
})

const api = {
  app: {
    getInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IPC.APP_GET_INFO),
    openPath: (target: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke(IPC.APP_OPEN_PATH, target),
    /** 开机自启的当前状态（现读系统，不是缓存的标志位） */
    getLaunchSettings: (): Promise<LaunchSettings> => ipcRenderer.invoke(IPC.APP_LAUNCH_GET),
    /** 开启 / 关闭开机自启，返回操作后的真实状态 */
    setLaunchAtLogin: (enabled: boolean): Promise<LaunchSettings> =>
      ipcRenderer.invoke(IPC.APP_LAUNCH_SET, enabled)
  },
  config: {
    /** 当前是否已配置、有哪些目录 */
    get: (): Promise<ConfigSummary> => ipcRenderer.invoke(IPC.CONFIG_GET),
    /** 弹系统目录选择框；用户取消返回 null */
    pickDirectory: (): Promise<string | null> => ipcRenderer.invoke(IPC.CONFIG_PICK_DIRECTORY),
    /** 检查一个目录：定位 MY#DATA + 五项校验，不落盘 */
    inspectDir: (target: string): Promise<GameDirInspection> =>
      ipcRenderer.invoke(IPC.CONFIG_INSPECT_DIR, target),
    /** 保存（或覆盖）唯一的游戏目录 */
    saveGameDir: (input: { root: string; label?: string }): Promise<SaveGameDirResult> =>
      ipcRenderer.invoke(IPC.CONFIG_SAVE_GAME_DIR, input),
    /** 清除游戏目录配置（历史账本不受影响） */
    clearGameDir: (): Promise<SaveGameDirResult> => ipcRenderer.invoke(IPC.CONFIG_CLEAR_GAME_DIR)
  },
  report: {
    /** 生成环境检测报告；只读游戏目录，报告落在应用数据目录 */
    generate: (): Promise<EnvReportResult> => ipcRenderer.invoke(IPC.REPORT_GENERATE)
  },
  ledger: {
    /** 账本列表（已 join 角色信息） */
    list: (): Promise<LedgerRowData[]> => ipcRenderer.invoke(IPC.LEDGER_LIST),
    /** 带筛选/排序/分页的查询；返回这一页 + 同条件的全量聚合 */
    query: (filter: RaidFilter): Promise<RaidPage> =>
      ipcRenderer.invoke(IPC.LEDGER_QUERY, filter),
    /** 账本汇总（只算未排除的场次） */
    summary: (): Promise<LedgerSummary> => ipcRenderer.invoke(IPC.LEDGER_SUMMARY),
    /**
     * 导出当前筛选：CSV / Excel / 图片。
     * 渲染层只传格式与筛选条件，存到哪由主进程的保存框决定（INV-11）。
     */
    exportLedger: (request: ExportRequest): Promise<ExportResult> =>
      ipcRenderer.invoke(IPC.LEDGER_EXPORT, request),
    /**
     * 订阅"账本变了"。返回取消订阅函数——组件卸载必须调，否则热更新会叠加监听。
     * 只把回调透出去，不把 event 对象给渲染层。
     */
    onChanged: (handler: () => void): (() => void) => {
      const listener = (): void => handler()
      ipcRenderer.on(IPC.LEDGER_CHANGED, listener)
      return () => {
        ipcRenderer.removeListener(IPC.LEDGER_CHANGED, listener)
      }
    },
    /** 订阅"自动识别并新建账本成功"提示；返回取消订阅函数 */
    onAutoRecorded: (handler: (payload: AutoRecordedPayload) => void): (() => void) => {
      const listener = (_event: unknown, payload: AutoRecordedPayload): void => handler(payload)
      ipcRenderer.on(IPC.LEDGER_AUTO_RECORDED, listener)
      return () => {
        ipcRenderer.removeListener(IPC.LEDGER_AUTO_RECORDED, listener)
      }
    },
    /** 订阅"记账成功提示音"；返回取消订阅函数 */
    onPlayNotifySound: (handler: () => void): (() => void) => {
      notifySoundHandler = handler
      if (pendingNotifySound) {
        pendingNotifySound = false
        queueMicrotask(handler)
      }
      return () => {
        if (notifySoundHandler === handler) notifySoundHandler = null
      }
    },
    /** 一场副本的明细（掉落 + 收支），拆分对话框用 */
    raidDetails: (raidId: number): Promise<RaidDetailRow[]> =>
      ipcRenderer.invoke(IPC.LEDGER_RAID_DETAILS, raidId),
    /** 场次详情页：标题 + 指标 + 收支 + 聊天来源时间线 */
    raidDetail: (raidId: number): Promise<RaidDetailData | null> =>
      ipcRenderer.invoke(IPC.LEDGER_RAID_DETAIL, raidId),
    /** 一场里本角色买下的东西，账本列表的支出下钻用 */
    expenses: (raidId: number): Promise<RaidExpenses> =>
      ipcRenderer.invoke(IPC.LEDGER_RAID_EXPENSES, raidId),
    /** 把 mergeId 整场并入 keepId；返回失败原因给界面直接显示 */
    merge: (keepId: number, mergeId: number): Promise<EditResult> =>
      ipcRenderer.invoke(IPC.LEDGER_MERGE, keepId, mergeId),
    /** 行内改账：把一场的收入或支出改成新值（单位金） */
    adjust: (raidId: number, field: 'income' | 'expense', value: number): Promise<EditResult> =>
      ipcRenderer.invoke(IPC.LEDGER_ADJUST, raidId, field, value),
    /** 从一场里拆出所选明细，新建一条草稿场次 */
    split: (raidId: number, lootIds: number[], accountIds: number[]): Promise<EditResult> =>
      ipcRenderer.invoke(IPC.LEDGER_SPLIT, raidId, lootIds, accountIds),
    /** 撤销一次改账（按 edit_logs 的快照还原） */
    undo: (logId: number): Promise<EditResult> => ipcRenderer.invoke(IPC.LEDGER_UNDO, logId),
    /** 最近的操作记录 */
    recentEdits: (): Promise<EditLogEntry[]> => ipcRenderer.invoke(IPC.LEDGER_RECENT_EDITS),
    /** 人工记一笔；失败原因原样返回给表单显示 */
    createManual: (input: ManualRaidInput): Promise<ManualRaidResult> =>
      ipcRenderer.invoke(IPC.LEDGER_MANUAL_CREATE, input)
  },
  character: {
    /** 角色档案 + 各自的场次与收支 */
    list: (): Promise<CharacterRow[]> => ipcRenderer.invoke(IPC.CHARACTER_LIST),
    /** 心法还没确认过的角色（角色页弹选择用） */
    listPendingSchool: (): Promise<PendingCharacter[]> =>
      ipcRenderer.invoke(IPC.CHARACTER_SCHOOL_PENDING),
    /** 写心法并置为已确认；失败原因原样返回 */
    setSchool: (characterId: number, school: string): Promise<CharacterSchoolResult> =>
      ipcRenderer.invoke(IPC.CHARACTER_SCHOOL_SET, { characterId, school }),
    /** 写入背包金币（单位：金） */
    setGold: (characterId: number, gold: number): Promise<CharacterGoldResult> =>
      ipcRenderer.invoke(IPC.CHARACTER_GOLD_SET, { characterId, gold }),
    /** 切换该角色是否计入背包金币合计 */
    setGoldIncluded: (characterId: number, included: boolean): Promise<CharacterGoldResult> =>
      ipcRenderer.invoke(IPC.CHARACTER_GOLD_INCLUDED_SET, { characterId, included })
  },
  stats: {
    /** 统计总览 + 按副本 / 按角色 / 按月；`from`/`to` 与账本筛选同义 */
    overview: (filter?: Pick<RaidFilter, 'from' | 'to'>): Promise<StatisticsData> =>
      ipcRenderer.invoke(IPC.STATS_OVERVIEW, filter ?? {})
  },
  diagnostics: {
    /** 聊天记账流水线计数（只读） */
    chatlog: (): Promise<ChatlogDiagnostics> => ipcRenderer.invoke(IPC.DIAGNOSTICS_CHATLOG)
  },
  presence: {
    /** 当前登录角色（没有在线角色时为 null） */
    current: (): Promise<CurrentRoleInfo | null> => ipcRenderer.invoke(IPC.PRESENCE_CURRENT),
    /** 订阅角色变化；返回取消订阅函数 */
    onChanged: (handler: (role: CurrentRoleInfo | null) => void): (() => void) => {
      const listener = (_event: unknown, role: CurrentRoleInfo | null): void => handler(role)
      ipcRenderer.on(IPC.PRESENCE_CHANGED, listener)
      return () => {
        ipcRenderer.removeListener(IPC.PRESENCE_CHANGED, listener)
      }
    }
  },
  log: {
    /** 把一条错误交给主进程落盘，返回日志文件路径 */
    report: (input: ErrorReportInput): Promise<{ ok: boolean; path: string | null }> =>
      ipcRenderer.invoke(IPC.LOG_REPORT, input),
    /** 日志目录与最近几个日志文件 */
    getInfo: (): Promise<ErrorLogInfo> => ipcRenderer.invoke(IPC.LOG_GET_INFO)
  },
  window: {
    minimize: (): void => ipcRenderer.send(IPC.WINDOW_MINIMIZE),
    toggleMaximize: (): void => ipcRenderer.send(IPC.WINDOW_TOGGLE_MAXIMIZE),
    close: (): void => ipcRenderer.send(IPC.WINDOW_CLOSE)
  },
  floatBall: {
    /** 取当前状态；启用时主进程会顺手把球建起来 */
    get: (): Promise<FloatBallState> => ipcRenderer.invoke(IPC.FLOATBALL_GET),
    /** 开 / 关悬浮球，立即生效 */
    setEnabled: (enabled: boolean): Promise<FloatBallState> =>
      ipcRenderer.invoke(IPC.FLOATBALL_SET_ENABLED, enabled),
    /** 拖动到屏幕绝对坐标（DIP），主进程负责钳制与落盘 */
    move: (x: number, y: number): Promise<FloatBallState> =>
      ipcRenderer.invoke(IPC.FLOATBALL_MOVE, { x, y }),
    /** 单击：显示 / 隐藏主窗口 */
    click: (): void => ipcRenderer.send(IPC.FLOATBALL_CLICK),
    /** 右键菜单 */
    openMenu: (): void => ipcRenderer.send(IPC.FLOATBALL_MENU)
  },
  notifyToast: {
    /** 订阅置顶提示条内容；返回取消订阅函数 */
    onShow: (handler: (payload: AutoRecordedPayload) => void): (() => void) => {
      toastHandler = handler
      if (pendingToastPayload) {
        const payload = pendingToastPayload
        pendingToastPayload = null
        queueMicrotask(() => handler(payload))
      }
      return () => {
        if (toastHandler === handler) toastHandler = null
      }
    },
    /** 点击提示条：打开对应场次详情 */
    openRaid: (raidId: number): void => {
      ipcRenderer.send(IPC.NOTIFY_TOAST_OPEN_RAID, raidId)
    }
  },
  nav: {
    /**
     * 托盘菜单要点"打开账本"时，主进程会推一个路由过来。
     * 同样返回取消订阅函数，组件卸载必须调。
     */
    onGo: (handler: (path: string) => void): (() => void) => {
      const listener = (_event: unknown, path: string): void => handler(path)
      ipcRenderer.on(IPC.NAV_GO, listener)
      return () => {
        ipcRenderer.removeListener(IPC.NAV_GO, listener)
      }
    }
  }
}

export type ElectronAPI = typeof api

contextBridge.exposeInMainWorld('electronAPI', api)
