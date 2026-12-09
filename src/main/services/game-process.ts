import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { GAME_PROCESS_NAME } from '@shared/constants'

/**
 * 游戏进程检测（E01-S8）。
 *
 * 用 `tasklist` 轮询而不是给进程挂钩子：游戏是别人家的程序，我们没有任何注入的理由，
 * 5 秒一次的系统调用开销可以忽略，而"要不要记这一场"根本不靠进程判断——
 * 那靠 gkp 文件变化（E01-S5）。
 *
 * 这里只回答一个问题：游戏开着没有。用来决定要不要在托盘提示"已检测到剑网三"。
 */

const execFileAsync = promisify(execFile)

/** tasklist 单次允许的超时：卡住的 tasklist 不能拖垮下一次轮询 */
const TASK_LIST_TIMEOUT_MS = 4000
/** 检测失败（tasklist 本身出问题）时的日志节流，避免每 5 秒刷一条 */
const ERROR_LOG_INTERVAL_MS = 10 * 60 * 1000

/**
 * `tasklist /FI "IMAGENAME eq JX3.exe" /NH` 的输出里有没有这个进程。
 *
 * 匹配不到时 Windows 打的是 `INFO: No tasks are running which match...`，
 * 所以不能简单用 `includes('JX3.exe')` 之外的花样——但也要避免把
 * `JX3Update.exe` 之类一起算进去，因此按独立词边界匹配。
 */
export function parseTasklistOutput(stdout: string): boolean {
  const pattern = new RegExp(`(^|[\\s"])${GAME_PROCESS_NAME.replace(/\./g, '\\.')}($|[\\s"])`, 'i')
  return pattern.test(stdout)
}

/** 查一次游戏是否在运行。任何异常都按"没运行"处理，不往上抛 */
export async function isGameRunning(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  try {
    const { stdout } = await execFileAsync(
      'tasklist',
      ['/FI', `IMAGENAME eq ${GAME_PROCESS_NAME}`, '/NH'],
      { windowsHide: true, timeout: TASK_LIST_TIMEOUT_MS }
    )
    return parseTasklistOutput(String(stdout))
  } catch (error) {
    // tasklist 在无匹配时可能以非零码退出，stdout 里仍带 INFO 行
    const stdout = (error as { stdout?: string }).stdout
    if (typeof stdout === 'string' && stdout.length > 0) return parseTasklistOutput(stdout)
    return false
  }
}

export interface GamePollingOptions {
  /** 轮询间隔，默认 5 秒 */
  intervalMs?: number
  /** 只在状态翻转时回调：启动 / 退出 */
  onRunningChange: (running: boolean) => void
}

const DEFAULT_INTERVAL_MS = 5000

let timer: NodeJS.Timeout | null = null
let inFlight = false
let lastKnown = false
let started = false
let lastErrorLogAt = 0

/**
 * 开始轮询。重复调用是安全的：先停旧的再起新的，永远只有一个 timer。
 * 冷启动立刻查一次，这样"游戏已经开着了才启动工具"也能马上知道。
 */
export function startGamePolling(options: GamePollingOptions): void {
  stopGamePolling()
  if (process.platform !== 'win32') return

  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  started = true
  lastKnown = false

  const tick = async (): Promise<void> => {
    if (inFlight) return
    inFlight = true
    try {
      const running = await isGameRunning()
      if (running !== lastKnown) {
        lastKnown = running
        options.onRunningChange(running)
      }
    } catch (error) {
      const now = Date.now()
      if (now - lastErrorLogAt > ERROR_LOG_INTERVAL_MS) {
        lastErrorLogAt = now
        // 检测失败不落盘：它不影响记账，只是少一条提示
        console.warn('[game-process] 进程检测失败:', error)
      }
    } finally {
      inFlight = false
    }
  }

  void tick()
  timer = setInterval(() => void tick(), intervalMs)
  // 有未完成的异步探测时不让它单独把进程吊住
  timer.unref?.()
}

export function stopGamePolling(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  started = false
  inFlight = false
  lastKnown = false
}

/** 供设置页/诊断展示：当前是否在轮询、上次结论 */
export function gamePollingState(): { started: boolean; running: boolean } {
  return { started, running: lastKnown }
}
