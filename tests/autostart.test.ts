import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 开机自启。
 *
 * electron 在这里被替身取代，是为了能固定三条最容易出错的行为：
 * - 开发模式下绝不写注册表（否则会注册一个空 Electron）；
 * - 状态只认回读结果；
 * - 被安全软件静默拦下时，必须把"没生效"告诉用户，而不是假装成功。
 */
const state = vi.hoisted(() => ({
  packaged: true,
  openAtLogin: false,
  getThrows: false,
  ignoreSet: false
}))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return state.packaged
    },
    getLoginItemSettings: () => {
      if (state.getThrows) throw new Error('注册表读不了')
      return { openAtLogin: state.openAtLogin }
    },
    setLoginItemSettings: (options: { openAtLogin: boolean }) => {
      if (state.ignoreSet) return
      state.openAtLogin = options.openAtLogin
    }
  }
}))

const { readLaunchState, setLaunchAtLogin } = await import('@main/services/autostart')

beforeEach(() => {
  state.packaged = true
  state.openAtLogin = false
  state.getThrows = false
  state.ignoreSet = false
})

describe('readLaunchState', () => {
  it('开发模式直接判不可用，连注册表都不碰', () => {
    state.packaged = false
    state.openAtLogin = true

    const result = readLaunchState()
    expect(result.supported).toBe(false)
    expect(result.openAtLogin).toBe(false)
    expect(result.reason).toContain('开发模式')
  })

  it('安装版如实回读系统状态', () => {
    state.openAtLogin = true
    expect(readLaunchState()).toMatchObject({ supported: true, openAtLogin: true })
  })

  it('读失败按不可用处理，不假装是关闭状态', () => {
    state.getThrows = true
    const result = readLaunchState()
    expect(result.supported).toBe(false)
    expect(result.reason).toContain('注册表读不了')
  })
})

describe('setLaunchAtLogin', () => {
  it('开启后回读为已开启', () => {
    const result = setLaunchAtLogin(true)
    expect(result).toMatchObject({ supported: true, openAtLogin: true })
    expect(result.reason).toBeUndefined()
  })

  it('关闭后回读为已关闭', () => {
    state.openAtLogin = true
    const result = setLaunchAtLogin(false)
    expect(result.openAtLogin).toBe(false)
  })

  it('系统静默忽略时把真相说出来', () => {
    state.ignoreSet = true
    const result = setLaunchAtLogin(true)
    expect(result.openAtLogin).toBe(false)
    expect(result.reason).toContain('没有接受')
  })

  it('开发模式调用不产生副作用', () => {
    state.packaged = false
    const result = setLaunchAtLogin(true)
    expect(result.supported).toBe(false)
    expect(state.openAtLogin).toBe(false)
  })
})
