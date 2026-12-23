import { describe, expect, it } from 'vitest'
import { XINFA_LIST } from '@shared/xinfa'
import { normalizeSchoolName, schoolIconUrl } from '../src/renderer/utils/school-icons'

describe('悬浮球门派矢量图标映射', () => {
  it('每个心法都能归一到门派并拿到本地 SVG 图标', () => {
    for (const xinfa of XINFA_LIST) {
      expect(normalizeSchoolName(xinfa.name), xinfa.name).toBe(xinfa.school)
      expect(schoolIconUrl(xinfa.name), xinfa.name).toBeTruthy()
    }
  })

  it('也兼容直接传入门派名', () => {
    expect(schoolIconUrl('天策')).toBeTruthy()
    expect(schoolIconUrl('无相楼')).toBeTruthy()
  })

  it('未登录或无法识别时返回 null，由悬浮球退回默认字标', () => {
    expect(normalizeSchoolName(null)).toBe('')
    expect(schoolIconUrl(null)).toBeNull()
    expect(schoolIconUrl('')).toBeNull()
    expect(schoolIconUrl('不存在的心法')).toBeNull()
  })
})