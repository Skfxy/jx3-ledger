/**
 * 门派配色：给角色名前面那个小圆点用，一眼能分出心法归属。
 * 颜色只求区分度，不追求和游戏内 UI 完全一致——真按游戏取色反而会糊成一片。
 */
export interface SchoolStyle {
  /** 圆点里显示的一个字，两字门派就取第一个 */
  short: string
  color: string
}

const STYLES: Record<string, SchoolStyle> = {
  藏剑: { short: '剑', color: '#d9a520' },
  七秀: { short: '秀', color: '#e16a9b' },
  万花: { short: '花', color: '#8a6bbf' },
  纯阳: { short: '阳', color: '#4a7fd4' },
  天策: { short: '策', color: '#d4583f' },
  少林: { short: '禅', color: '#c9a227' },
  五毒: { short: '毒', color: '#9b4f96' },
  苍云: { short: '苍', color: '#4a7c59' },
  丐帮: { short: '丐', color: '#a9714b' },
  霸刀: { short: '刀', color: '#7a8a99' },
  长歌: { short: '歌', color: '#4aa3a3' },
  蓬莱: { short: '蓬', color: '#3f8fd0' },
  凌雪阁: { short: '雪', color: '#5b6bc0' },
  衍天宗: { short: '衍', color: '#5a5fa8' },
  药宗: { short: '药', color: '#6aa84f' },
  万灵山庄: { short: '灵', color: '#b06a4a' },
  刀宗: { short: '宗', color: '#6b7a8a' },
  段氏: { short: '段', color: '#7a8f4a' },
  无相楼: { short: '相', color: '#a05a7a' },
  明教: { short: '明', color: '#c0632f' }
}

const FALLBACK: SchoolStyle = { short: '？', color: '#909399' }

export function schoolStyle(school?: string): SchoolStyle {
  if (!school) return FALLBACK
  return STYLES[school] ?? { short: school.slice(0, 1), color: FALLBACK.color }
}
