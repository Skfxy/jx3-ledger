import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, watch } from 'node:fs'
import type { FSWatcher, Stats } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, join, relative, sep } from 'node:path'
import { GKP_CURRENT_FILE, GKP_SUBDIR } from '@shared/constants'
import { listCharDataDirs } from '@main/services/game-dir'

/**
 * 金团文件监听与快照（E01-S5）。
 *
 * 三件事：
 * 1. 只监听 `<角色>/userdata/gkp` 这一层（depth 1），不监听游戏目录的其它地方；
 * 2. 事件按文件防抖合并，等文件"写完不再变"（mtime + size 稳定 800ms）才动手；
 * 3. 复制到应用自己的 tmp 目录再交给解析——**游戏正在写的文件绝不直接解析**。
 *
 * 选择 node:fs 的原生 watch 而不是 chokidar：
 * 本产品只跑 Windows，`fs.watch` 在 NTFS 本地盘上足够可靠，而我们的监听面很小
 * （每个角色一个目录，十来号人也就十来个 watcher），不值得为它引一个第三方依赖
 * 和它自带的轮询/深度遍历。网络盘/移动硬盘的极端场景交给"目录消失就停"兜底。
 *
 * 这个模块不依赖 electron，用临时目录即可单测。
 */

/** 同一文件的事件合并窗口 */
const DEFAULT_DEBOUNCE_MS = 500
/** mtime + size 连续稳定这么久，才认为游戏写完了 */
const DEFAULT_STABLE_MS = 800
/** 稳定性轮询间隔 */
const DEFAULT_POLL_MS = 120
/** 小于这个字节数基本可以断定是写了一半 */
const DEFAULT_HALF_WRITE_BYTES = 32
/** 判定半写后等这么久再试一次 */
const DEFAULT_RETRY_DELAY_MS = 2000
/** 等文件写完的最长时间，超时就按当前内容处理 */
const MAX_STABLE_WAIT_MS = 10_000

export interface Snapshot {
  /** 游戏目录里的原文件 */
  sourcePath: string
  /** 快照路径（userData/tmp/<uuid>.jx3dat） */
  snapshotPath: string
  /** 归档文件的留档路径（userData/sources/<hash>.jx3dat）；current 没有 */
  sourceCopyPath?: string
  character: string
  fileName: string
  size: number
  /** 快照时刻源文件的 mtime，用于排查"是不是还在写" */
  mtimeMs: number
  contentHash: string
  isArchive: boolean
}

export type SkipReason = 'half-write' | 'vanished' | 'read-failed' | 'changed-during-copy'

export interface Skip {
  sourcePath: string
  reason: SkipReason
  attempts: number
}

export interface GkpWatcherOptions {
  /** 快照落盘目录 */
  tmpDir: string
  /** 归档留档目录 */
  sourcesDir: string
  onSnapshot: (snapshot: Snapshot) => void
  onSkip: (skip: Skip) => void
  onError?: (message: string) => void
  debounceMs?: number
  stableMs?: number
  pollMs?: number
  halfWriteBytes?: number
  retryDelayMs?: number
}

interface Timing {
  debounceMs: number
  stableMs: number
  pollMs: number
  halfWriteBytes: number
  retryDelayMs: number
}

type SnapshotAttempt =
  | { ok: true; snapshot: Snapshot }
  | { ok: false; reason: SkipReason }

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isDataFile(name: string): boolean {
  return name.toLowerCase().endsWith('.jx3dat')
}

export class GkpWatcher {
  private readonly timing: Timing
  private watchers = new Map<string, FSWatcher>()
  /** MY#DATA 根上的 watcher，只用来发现新角色目录 */
  private rootWatcher: FSWatcher | null = null
  private pending = new Map<string, NodeJS.Timeout>()
  private rescanTimer: NodeJS.Timeout | null = null
  private dataDir: string | null = null

  /** 计数给日志与测试用：事件数、合并后的批次数、成功快照数、跳过数 */
  readonly stats = { events: 0, batches: 0, snapshots: 0, skipped: 0 }

  constructor(private readonly options: GkpWatcherOptions) {
    this.timing = {
      debounceMs: options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
      stableMs: options.stableMs ?? DEFAULT_STABLE_MS,
      pollMs: options.pollMs ?? DEFAULT_POLL_MS,
      halfWriteBytes: options.halfWriteBytes ?? DEFAULT_HALF_WRITE_BYTES,
      retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
    }
  }

  get watching(): boolean {
    return this.watchers.size > 0
  }

  get watchedDirs(): number {
    return this.watchers.size
  }

  /**
   * 开始监听。重复调用等价于"先 watch 完再 unwatch"：
   * 目录换了、插件重装了都走这里，不留旧 watcher。
   */
  start(dataDir: string): void {
    this.stop()
    this.dataDir = dataDir
    mkdirSync(this.options.tmpDir, { recursive: true })
    mkdirSync(this.options.sourcesDir, { recursive: true })

    for (const gkpDir of this.findGkpDirs(dataDir)) {
      this.addWatcher(gkpDir)
    }

    // 角色可能新登录后才出现目录，盯一眼 MY#DATA 这一层，有新增就重扫
    try {
      this.rootWatcher = watch(dataDir, { persistent: true }, () => this.scheduleRescan())
      this.rootWatcher.on('error', () => {
        try {
          this.rootWatcher?.close()
        } catch {
          // 忽略
        }
        this.rootWatcher = null
      })
    } catch (error) {
      this.options.onError?.(`无法监听 MY#DATA：${String(error)}`)
    }
  }

  stop(): void {
    for (const timer of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    if (this.rescanTimer) {
      clearTimeout(this.rescanTimer)
      this.rescanTimer = null
    }
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close()
      } catch {
        // 目录已经不存在时 close 可能抛，忽略即可
      }
    }
    this.watchers.clear()
    try {
      this.rootWatcher?.close()
    } catch {
      // 忽略
    }
    this.rootWatcher = null
    this.dataDir = null
  }

  /** 重新扫一遍角色目录（新增角色 / 目录被替换） */
  private scheduleRescan(): void {
    if (this.rescanTimer) clearTimeout(this.rescanTimer)
    this.rescanTimer = setTimeout(() => {
      this.rescanTimer = null
      if (!this.dataDir) return
      for (const gkpDir of this.findGkpDirs(this.dataDir)) {
        if (!this.watchers.has(gkpDir)) this.addWatcher(gkpDir)
      }
    }, this.timing.debounceMs)
  }

  /**
   * 要挂 watcher 的 gkp 目录。
   *
   * 真机两种结构并存：`<角色>/userdata/gkp` 与 `<UID>@<客户端>/<角色>/userdata/gkp`。
   * 所以这里不自己拼层级，直接复用定位器那套「其下确实有 userdata/gkp」的判定，免得两边口径走散。
   */
  private findGkpDirs(dataDir: string): string[] {
    try {
      readdirSync(dataDir)
    } catch {
      this.options.onError?.(`读不到 MY#DATA：${dataDir}`)
      return []
    }
    return listCharDataDirs(dataDir).map((dir) => join(dir.path, ...GKP_SUBDIR.split('/')))
  }

  private addWatcher(dir: string): void {
    if (this.watchers.has(dir)) return
    try {
      const watcher = watch(dir, { persistent: true }, (_event, fileName) => {
        if (!fileName || !isDataFile(fileName)) return
        this.onFileEvent(join(dir, fileName))
      })
      watcher.on('error', (error) => {
        this.options.onError?.(`监听中断：${dir} ${String(error)}`)
        // 目录被删/被改名：先摘掉，等下一次 start 或重扫
        try {
          watcher.close()
        } catch {
          // 忽略
        }
        this.watchers.delete(dir)
      })
      this.watchers.set(dir, watcher)
    } catch (error) {
      this.options.onError?.(`无法监听 ${dir}：${String(error)}`)
    }
  }

  /** 事件合并：同一文件 500ms 内多次 change 只处理最后一次 */
  private onFileEvent(file: string): void {
    this.stats.events += 1
    const existing = this.pending.get(file)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.pending.delete(file)
      this.stats.batches += 1
      void this.process(file)
    }, this.timing.debounceMs)
    this.pending.set(file, timer)
  }

  /** 等文件不再变化；超时也放行（宁可给解析一个可能不完整的快照，也别永远不处理） */
  private async waitStable(file: string): Promise<boolean> {
    const startedAt = Date.now()
    let last = safeStat(file)
    if (!last) return false
    let unchangedSince = startedAt

    while (Date.now() - startedAt < MAX_STABLE_WAIT_MS) {
      await delay(this.timing.pollMs)
      const current = safeStat(file)
      if (!current) return false
      if (current.mtimeMs !== last.mtimeMs || current.size !== last.size) {
        last = current
        unchangedSince = Date.now()
        continue
      }
      if (Date.now() - unchangedSince >= this.timing.stableMs) return true
    }
    return true
  }

  private async process(file: string): Promise<void> {
    if (!(await this.waitStable(file))) {
      this.fail({ sourcePath: file, reason: 'vanished', attempts: 1 })
      return
    }

    // 半写很常见（游戏刚 open 完还没 flush），给它一次机会，第二次还不行就记 skipped
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const result = this.snapshotOnce(file)
      if (result.ok) {
        this.stats.snapshots += 1
        this.options.onSnapshot(result.snapshot)
        return
      }
      if (result.reason !== 'half-write' || attempt === 2) {
        this.fail({ sourcePath: file, reason: result.reason, attempts: attempt })
        return
      }
      await delay(this.timing.retryDelayMs)
      if (!(await this.waitStable(file))) {
        this.fail({ sourcePath: file, reason: 'vanished', attempts: attempt + 1 })
        return
      }
    }
  }

  private fail(skip: Skip): void {
    this.stats.skipped += 1
    this.options.onSkip(skip)
  }

  /**
   * 复制一份出来。整个过程对源文件只读：
   * 复制前后各 stat 一次，变了就说明游戏还在写，这一份作废。
   */
  private snapshotOnce(file: string): SnapshotAttempt {
    const before = safeStat(file)
    if (!before || !before.isFile()) return { ok: false, reason: 'vanished' }
    if (before.size < this.timing.halfWriteBytes) return { ok: false, reason: 'half-write' }

    let raw: Buffer
    try {
      raw = readFileSync(file)
    } catch {
      return { ok: false, reason: 'read-failed' }
    }

    const snapshotPath = join(this.options.tmpDir, `${randomUUID()}.jx3dat`)
    try {
      copyFileSync(file, snapshotPath)
    } catch {
      return { ok: false, reason: 'read-failed' }
    }

    const after = safeStat(file)
    if (!after || after.mtimeMs !== before.mtimeMs || after.size !== before.size) {
      return { ok: false, reason: 'changed-during-copy' }
    }

    const fileName = basename(file)
    const isArchive = fileName !== GKP_CURRENT_FILE
    const contentHash = createHash('sha256').update(raw).digest('hex')

    let sourceCopyPath: string | undefined
    if (isArchive) {
      const target = join(this.options.sourcesDir, `${contentHash}.jx3dat`)
      if (!existsSync(target)) {
        try {
          copyFileSync(file, target)
        } catch {
          // 留档失败不影响本次快照可用，下一轮还会再来
        }
      }
      sourceCopyPath = target
    }

    return {
      ok: true,
      snapshot: {
        sourcePath: file,
        snapshotPath,
        sourceCopyPath,
        character: this.characterOf(file),
        fileName,
        size: raw.byteLength,
        mtimeMs: before.mtimeMs,
        contentHash,
        isArchive
      }
    }
  }

  /** `<MY#DATA>/[账号层/]<角色>/userdata/gkp/x.jx3dat` → 角色（账号层结构返回 `UID@客户端/角色`） */
  private characterOf(file: string): string {
    if (!this.dataDir) return ''
    const rel = relative(this.dataDir, file)
    if (!rel || rel.startsWith('..')) return ''
    const parts = rel.split(sep)
    // 末尾固定是 userdata / gkp / 文件名 三段，前面全部是角色（可能带账号层）
    const ownerSegments = parts.slice(0, Math.max(1, parts.length - 3))
    return ownerSegments.join('/')
  }
}

function safeStat(file: string): Stats | null {
  try {
    return statSync(file)
  } catch {
    return null
  }
}
