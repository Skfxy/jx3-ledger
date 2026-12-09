import { describe, expect, it } from 'vitest'
import { HIDDEN_ARG, shouldStartHidden } from '@main/services/startup'

/**
 * 启动参数判定。看起来琐碎，但它是"开机自启会不会当着你面弹窗"的唯一开关，
 * 值得单独钉死——写错了用户第二天开机就会被一个窗口怼脸。
 */

describe('shouldStartHidden', () => {
  it('参数里带 --hidden 时为真', () => {
    expect(shouldStartHidden([process.execPath, HIDDEN_ARG])).toBe(true)
  })

  it('没有参数时为假（用户双击启动）', () => {
    expect(shouldStartHidden([process.execPath])).toBe(false)
  })

  it('只认完整参数，前缀相近的不算', () => {
    expect(shouldStartHidden([process.execPath, '--hidden-extra'])).toBe(false)
    expect(shouldStartHidden([process.execPath, 'hidden'])).toBe(false)
  })

  it('带其它参数不影响判定', () => {
    expect(shouldStartHidden([process.execPath, '--no-sandbox', HIDDEN_ARG])).toBe(true)
  })
})
