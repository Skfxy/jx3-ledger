import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GAME_PROCESS_NAMES } from '@shared/constants'

/**
 * 游戏进程检测（E01-S8）。
 *
 * 用 `tasklist` 轮询而不是给进程挂钩子：游戏是别人家的程序，我们没有任何注入的理由。
 * 这里只回答两件事：游戏开着没有、这个进程是什么时候启动的（用于判断当前登录角色，
 * 做法参考 JX3TNT：只查进程存在与启动时间，不读内存、不注入）。
 */

const execFileAsync = promisify(execFile)

/** tasklist / PowerShell 单次允许的超时：卡住的进程查询不能拖垮下一次轮询 */
const TASK_LIST_TIMEOUT_MS = 4000
const PROCESS_QUERY_TIMEOUT_MS = 5000
/** 检测失败（tasklist 本身出问题）时的日志节流，避免每 5 秒刷一条 */
const ERROR_LOG_INTERVAL_MS = 10 * 60 * 1000

const PROCESS_NAME_SET = new Set<string>(GAME_PROCESS_NAMES.map((name) => name.toLowerCase()))

/** `tasklist /NH` 的输出里解析出游戏进程 PID（去重） */
export function parseTasklistPids(stdout: string): number[] {
  const pids: number[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const matched = /^\s*"?([^\s"]+\.exe)"?\s+(\d+)\b/i.exec(line)
    if (!matched) continue
    if (!PROCESS_NAME_SET.has(matched[1].toLowerCase())) continue
    const pid = Number(matched[2])
    if (Number.isInteger(pid) && pid > 0 && !pids.includes(pid)) pids.push(pid)
  }
  return pids
}

/**
 * `tasklist /FI "IMAGENAME eq JX3ClientX64.exe" /NH` 的输出里有没有游戏进程。
 * 匹配不到时 Windows 打的是 `INFO: No tasks are running which match...`，不会命中。
 */
export function parseTasklistOutput(stdout: string): boolean {
  return parseTasklistPids(stdout).length > 0
}

/** 查一次游戏进程 PID 列表；任何异常按"没运行"处理，不往上抛 */
export async function listGameProcessPids(): Promise<number[]> {
  if (process.platform !== 'win32') return []
  const pids: number[] = []
  for (const name of GAME_PROCESS_NAMES) {
    try {
      const { stdout } = await execFileAsync(
        'tasklist',
        ['/FI', `IMAGENAME eq ${name}`, '/NH'],
        { windowsHide: true, timeout: TASK_LIST_TIMEOUT_MS }
      )
      for (const pid of parseTasklistPids(String(stdout))) {
        if (!pids.includes(pid)) pids.push(pid)
      }
    } catch (error) {
      // tasklist 在无匹配时可能以非零码退出，stdout 里仍带 INFO 行
      const stdout = (error as { stdout?: string }).stdout
      if (typeof stdout === 'string') {
        for (const pid of parseTasklistPids(stdout)) {
          if (!pids.includes(pid)) pids.push(pid)
        }
      }
    }
  }
  return pids
}

/** 查一次游戏是否在运行。任何异常都按"没运行"处理，不往上抛 */
export async function isGameRunning(): Promise<boolean> {
  return (await listGameProcessPids()).length > 0
}

function powershellPath(): string {
  const root = process.env.SystemRoot
  if (root) {
    const candidate = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (existsSync(candidate)) return candidate
  }
  return 'powershell.exe'
}

/**
 * 读取指定游戏进程的启动时间（Unix 毫秒）。只通过 Get-Process 读 StartTime，
 * 不碰游戏内存；失败返回 null，调用方自行降级。
 */
export async function queryProcessStartedAtMs(pid: number): Promise<number | null> {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return null
  const script = `$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($p){$p.StartTime.ToUniversalTime().ToString('o')}`
  try {
    const { stdout } = await execFileAsync(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: PROCESS_QUERY_TIMEOUT_MS, maxBuffer: 65536 }
    )
    const text = String(stdout).trim()
    if (!text) return null
    const ms = Date.parse(text)
    return Number.isFinite(ms) ? ms : null
  } catch {
    return null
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