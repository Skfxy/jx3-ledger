import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  readFloatBall,
  readConfig,
  setGameDir,
  writeFloatBall,
  clearGameDir
} from '@main/services/app-config'
import {
  clampToRect,
  clampToVisible,
  defaultPosition,
  type Rect
} from '@main/services/float-ball-geometry'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-ledger-ball-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const SIZE = 56

/** 1920×1080 主屏，任务栏 40px */
const PRIMARY: Rect = { x: 0, y: 0, width: 1920, height: 1040 }
/** 副屏挂在主屏右边，150% 缩放后逻辑尺寸 1280×720 */
const SECONDARY: Rect = { x: 1920, y: 0, width: 1280, height: 720 }

describe('clampToRect', () => {
  it('位置在内部时原样返回', () => {
    expect(clampToRect({ x: 300, y: 200 }, SIZE, PRIMARY)).toEqual({ x: 300, y: 200 })
  })

  it('左上越界时贴住左上角', () => {
    expect(clampToRect({ x: -100, y: -80 }, SIZE, PRIMARY)).toEqual({ x: 0, y: 0 })
  })

  it('右下越界时整颗球仍在屏内', () => {
    const point = clampToRect({ x: 5000, y: 5000 }, SIZE, PRIMARY)
    expect(point).toEqual({ x: PRIMARY.width - SIZE, y: PRIMARY.height - SIZE })
    // 右边缘不能越过工作区
    expect(point.x + SIZE).toBeLessThanOrEqual(PRIMARY.width)
    expect(point.y + SIZE).toBeLessThanOrEqual(PRIMARY.height)
  })

  it('屏比球还小时退化成屏幕原点，不返回负坐标', () => {
    const tiny: Rect = { x: 0, y: 0, width: 40, height: 40 }
    expect(clampToRect({ x: 10, y: 10 }, SIZE, tiny)).toEqual({ x: 0, y: 0 })
  })
})

describe('clampToVisible', () => {
  it('落在副屏里就留在副屏，不被拉回主屏', () => {
    const point = { x: 2400, y: 300 }
    expect(clampToVisible(point, SIZE, [PRIMARY, SECONDARY])).toEqual(point)
  })

  it('副屏被拔掉后回主屏并钳进可见区', () => {
    const point = clampToVisible({ x: 2400, y: 300 }, SIZE, [PRIMARY])
    expect(point).toEqual({ x: PRIMARY.width - SIZE, y: 300 })
  })

  it('跨屏缝隙时按球心判屏，并把球整个吸到那块屏上', () => {
    // 左上角贴在主屏最右侧，球心已经越过 1920 进入副屏 → 归副屏，左边缘推到 1920
    const point = clampToVisible({ x: 1920 - 10, y: 100 }, SIZE, [PRIMARY, SECONDARY])
    expect(point).toEqual({ x: 1920, y: 100 })
    expect(point.x).toBeGreaterThanOrEqual(SECONDARY.x)
  })

  it('没有可用屏幕时原样返回，不崩', () => {
    expect(clampToVisible({ x: 5, y: 6 }, SIZE, [])).toEqual({ x: 5, y: 6 })
  })
})

describe('defaultPosition', () => {
  it('默认落在主屏右下角，离边 24px', () => {
    expect(defaultPosition(SIZE, PRIMARY)).toEqual({
      x: PRIMARY.width - SIZE - 24,
      y: PRIMARY.height - SIZE - 24
    })
  })

  it('负坐标副屏（左侧挂着屏）也能算出位置', () => {
    const left: Rect = { x: -1280, y: 0, width: 1280, height: 720 }
    const point = defaultPosition(SIZE, left)
    expect(point.x).toBeGreaterThanOrEqual(left.x)
    expect(point.x + SIZE).toBeLessThanOrEqual(left.x + left.width)
  })
})

describe('悬浮球配置读写', () => {
  it('没写过时按关闭 + 无坐标处理', () => {
    const dir = makeTempDir()
    expect(readFloatBall(dir)).toEqual({ enabled: false })
  })

  it('写进去的位置能读回来', () => {
    const dir = makeTempDir()
    writeFloatBall(dir, { enabled: true, x: 120, y: 340 })
    expect(readFloatBall(dir)).toEqual({ enabled: true, x: 120, y: 340 })
  })

  it('坐标不是有限数时丢弃该项，不让 NaN 把球扔到屏外', () => {
    const dir = makeTempDir()
    writeFloatBall(dir, { enabled: true, x: Number.NaN, y: 100 })
    const config = readFloatBall(dir)
    expect(config.enabled).toBe(true)
    expect(config.x).toBeUndefined()
    // 好的那一半照旧保留，用户只需重拖一次而不是回默认位
    expect(config.y).toBe(100)
  })

  it('enabled 只认真正的 true', () => {
    const dir = makeTempDir()
    writeFloatBall(dir, { enabled: 'yes' as unknown as boolean, x: 1, y: 2 })
    expect(readFloatBall(dir).enabled).toBe(false)
  })

  it('配置里只剩悬浮球字段时也不丢', () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 1, ui: { floatBall: { enabled: true, x: 9, y: 9 } } }))
    expect(readFloatBall(dir)).toEqual({ enabled: true, x: 9, y: 9 })
  })
})

describe('改游戏目录不抹掉悬浮球设置', () => {
  it('setGameDir 之后 ui 仍在', () => {
    const dir = makeTempDir()
    writeFloatBall(dir, { enabled: true, x: 66, y: 88 })

    setGameDir(dir, {
      root: 'G:\\SeasunGame\\Game\\JX3',
      dataDir: 'G:\\SeasunGame\\Game\\JX3\\bin\\zhcn_hd\\interface\\MY#DATA'
    })

    const config = readConfig(dir)
    expect(config.ui?.floatBall).toEqual({ enabled: true, x: 66, y: 88 })
    expect(config.gameDir?.root).toContain('JX3')
  })

  it('clearGameDir 之后 ui 仍在', () => {
    const dir = makeTempDir()
    setGameDir(dir, { root: 'G:\\SeasunGame\\Game\\JX3' })
    writeFloatBall(dir, { enabled: true, x: 10, y: 20 })

    clearGameDir(dir)

    const config = readConfig(dir)
    expect(config.gameDir).toBeNull()
    expect(config.ui?.floatBall).toEqual({ enabled: true, x: 10, y: 20 })
    expect(existsSync(join(dir, 'config.json'))).toBe(true)
  })
})
