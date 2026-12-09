import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GkpWatcher } from '@main/services/gkp-watcher'
import type { Skip, Snapshot } from '@main/services/gkp-watcher'

/**
 * 监听层的测试全部用真实文件系统 + 收短的时序参数。
 * 要验证的核心不是"能监听到"，而是：连续写只处理一次、源文件不被碰、半写不炸。
 */

interface Sandbox {
  dataDir: string
  gkpDir: string
  tmpDir: string
  sourcesDir: string
  root: string
}

const sandboxes: Sandbox[] = []
const watchers: GkpWatcher[] = []

function makeSandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'jx3-watch-'))
  const dataDir = join(root, 'MY#DATA')
  const gkpDir = join(dataDir, '双梦@测试角色', 'userdata', 'gkp')
  mkdirSync(gkpDir, { recursive: true })
  const box: Sandbox = {
    root,
    dataDir,
    gkpDir,
    tmpDir: join(root, 'app-tmp'),
    sourcesDir: join(root, 'app-sources')
  }
  sandboxes.push(box)
  return box
}

interface Recorder {
  snapshots: Snapshot[]
  skips: Skip[]
  errors: string[]
}

function makeWatcher(box: Sandbox, recorder: Recorder): GkpWatcher {
  const watcher = new GkpWatcher({
    tmpDir: box.tmpDir,
    sourcesDir: box.sourcesDir,
    debounceMs: 80,
    stableMs: 100,
    pollMs: 20,
    halfWriteBytes: 32,
    retryDelayMs: 80,
    onSnapshot: (snapshot) => recorder.snapshots.push(snapshot),
    onSkip: (skip) => recorder.skips.push(skip),
    onError: (message) => recorder.errors.push(message)
  })
  watchers.push(watcher)
  return watcher
}

async function waitFor(condition: () => boolean, timeoutMs = 4000): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('等待条件超时')
}

const PAYLOAD = `return {\n  GKP_Map = { szName = "某副本" },\n  GKP_Record = { [1] = { nPrice = 1000 } },\n}`

afterEach(() => {
  while (watchers.length > 0) watchers.pop()?.stop()
  while (sandboxes.length > 0) {
    const box = sandboxes.pop()
    if (box) rmSync(box.root, { recursive: true, force: true })
  }
})

describe('监听与快照', () => {
  it('连续写 5 次只处理一次，快照与会话事件一一对应', async () => {
    const box = makeSandbox()
    const recorder: Recorder = { snapshots: [], skips: [], errors: [] }
    const watcher = makeWatcher(box, recorder)
    watcher.start(box.dataDir)

    const file = join(box.gkpDir, 'current.gkp.jx3dat')
    for (let index = 0; index < 5; index += 1) {
      writeFileSync(file, PAYLOAD)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }

    await waitFor(() => recorder.snapshots.length > 0)
    await new Promise((resolve) => setTimeout(resolve, 200))

    expect(watcher.stats.batches).toBe(1)
    expect(recorder.snapshots).toHaveLength(1)
    expect(watcher.stats.events).toBeGreaterThanOrEqual(1)
  })

  it('快照内容与源文件一致，源文件本身不被改动', async () => {
    const box = makeSandbox()
    const recorder: Recorder = { snapshots: [], skips: [], errors: [] }
    const watcher = makeWatcher(box, recorder)
    watcher.start(box.dataDir)

    const file = join(box.gkpDir, '2026-12-06-21-30.gkp.jx3dat')
    writeFileSync(file, PAYLOAD)
    await waitFor(() => recorder.snapshots.length > 0)

    const snapshot = recorder.snapshots[0]!
    expect(readFileSync(snapshot.snapshotPath, 'utf-8')).toBe(PAYLOAD)
    expect(readFileSync(file, 'utf-8')).toBe(PAYLOAD)
    expect(snapshot.size).toBe(Buffer.byteLength(PAYLOAD))
    expect(snapshot.character).toBe('双梦@测试角色')
  })

  it('归档文件额外留档到 sources/<hash>.jx3dat，current 不留', async () => {
    const box = makeSandbox()
    const recorder: Recorder = { snapshots: [], skips: [], errors: [] }
    const watcher = makeWatcher(box, recorder)
    watcher.start(box.dataDir)

    writeFileSync(join(box.gkpDir, '2026-12-06-21-30.gkp.jx3dat'), PAYLOAD)
    await waitFor(() => recorder.snapshots.length > 0)

    const archive = recorder.snapshots[0]!
    expect(archive.isArchive).toBe(true)
    expect(archive.sourceCopyPath).toBeDefined()
    expect(readFileSync(archive.sourceCopyPath!, 'utf-8')).toBe(PAYLOAD)
  })

  it('10 字节的半写文件：重试一次后记 skipped，不抛异常', async () => {
    const box = makeSandbox()
    const recorder: Recorder = { snapshots: [], skips: [], errors: [] }
    const watcher = makeWatcher(box, recorder)
    watcher.start(box.dataDir)

    writeFileSync(join(box.gkpDir, 'current.gkp.jx3dat'), 'return {1}')
    await waitFor(() => recorder.skips.length > 0, 6000)

    expect(recorder.snapshots).toHaveLength(0)
    expect(recorder.skips[0]?.reason).toBe('half-write')
    expect(recorder.skips[0]?.attempts).toBe(2)
    expect(watcher.stats.skipped).toBe(1)
  })

  it('账号层多一层的结构（UID@客户端/角色）也能挂上监听', async () => {
    const root = mkdtempSync(join(tmpdir(), 'jx3-watch-nested-'))
    const dataDir = join(root, 'MY#DATA')
    const gkpDir = join(dataDir, '198158383609986661@zhcn_hd', '素霏', 'userdata', 'gkp')
    mkdirSync(gkpDir, { recursive: true })
    const box: Sandbox = {
      root,
      dataDir,
      gkpDir,
      tmpDir: join(root, 'app-tmp'),
      sourcesDir: join(root, 'app-sources')
    }
    sandboxes.push(box)

    const recorder: Recorder = { snapshots: [], skips: [], errors: [] }
    const watcher = makeWatcher(box, recorder)
    watcher.start(dataDir)

    writeFileSync(join(gkpDir, '2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat'), PAYLOAD)
    await waitFor(() => recorder.snapshots.length > 0)

    expect(recorder.snapshots[0]?.character).toBe('198158383609986661@zhcn_hd/素霏')
  })

  it('stop 之后不再产生快照', async () => {
    const box = makeSandbox()
    const recorder: Recorder = { snapshots: [], skips: [], errors: [] }
    const watcher = makeWatcher(box, recorder)
    watcher.start(box.dataDir)
    watcher.stop()

    writeFileSync(join(box.gkpDir, '2026-12-06-22-00.gkp.jx3dat'), PAYLOAD)
    await new Promise((resolve) => setTimeout(resolve, 400))

    expect(recorder.snapshots).toHaveLength(0)
    expect(watcher.watching).toBe(false)
  })
})
