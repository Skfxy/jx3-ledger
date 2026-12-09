import { describe, expect, it } from 'vitest'
import { shouldHideOnClose } from '@main/services/close-behavior'

/**
 * 关窗判定。四条组合全部钉死：
 * 写反任何一条，用户要么关不掉窗口，要么以为它在后台其实早没了。
 */
describe('shouldHideOnClose', () => {
  it('正常情况收进托盘', () => {
    expect(shouldHideOnClose({ quitting: false, trayAvailable: true })).toBe(true)
  })

  it('正在退出时放行真关闭', () => {
    expect(shouldHideOnClose({ quitting: true, trayAvailable: true })).toBe(false)
  })

  it('托盘没建起来时放行真关闭，不留看不见的进程', () => {
    expect(shouldHideOnClose({ quitting: false, trayAvailable: false })).toBe(false)
  })

  it('既在退出又没托盘，当然直接关', () => {
    expect(shouldHideOnClose({ quitting: true, trayAvailable: false })).toBe(false)
  })
})
