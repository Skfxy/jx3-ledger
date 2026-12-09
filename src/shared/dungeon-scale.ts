/**
 * 副本规格（E02-S3）。
 *
 * 只回答一个问题：这是一场 25 人本、10 人本，还是别的？
 * 判定顺序：
 *   1. 副本名里带 `N人` —— 游戏自己写的规格最可信，优先采信
 *   2. 内置表 —— 名字不带规格的 5 人本靠它
 *   3. 都不命中 → unknown
 *
 * 为什么 unknown 要计入统计：表永远不可能全，若把「没收录」当成「不合格」，
 * 用户会发现这周的账凭空少了几场。宁可多记一场，也不要静默吞掉。
 */

export type DungeonScale = '25' | '10' | 'other' | 'unknown'

/** 给人看的标签，UI 不自己拼 */
export const SCALE_LABEL: Record<DungeonScale, string> = {
  '25': '25 人本',
  '10': '10 人本',
  other: '其他',
  unknown: '未知'
}

/** 「其他」是不是明确不该记账的规格（目前只有 5 人本） */
export const SCALE_EXCLUDED_NOTE = '5 人本，不计入统计'

/**
 * 名字不带「N人」的 5 人本。
 *
 * 宁缺勿错：错标成 other 会让整场从统计里消失，比漏一个副本严重得多。
 * 表里没收录的 5 人本会落到 unknown，仍计入统计，只是标签不对——可以事后补。
 */
const FIVE_MAN = [
  '无量宫',
  '风起稻香',
  '天子峰',
  '灵霄峡',
  '空雾峰',
  '剑冢',
  '日轮山城',
  '荻花宫',
  '光明顶',
  '梵空禅院',
  '无盐岛',
  '寇岛',
  '千岛湖',
  '龙渊泽',
  '璨翠海厅',
  '唐门密室',
  '五毒秘境'
]

function normalize(name: string): string {
  // 归档文件名里偶尔带空格或全角空格，先去干净再匹配
  return name.replace(/[\s\u3000]+/g, '')
}

export function parseDungeonScale(name: string | null | undefined): DungeonScale {
  const text = normalize(name ?? '')
  if (!text) return 'unknown'

  const matched = /(\d{1,3})\s*人/.exec(text)
  if (matched) {
    const size = Number(matched[1])
    if (size === 25) return '25'
    if (size === 10) return '10'
    return 'other'
  }

  for (const dungeon of FIVE_MAN) {
    if (text.includes(dungeon)) return 'other'
  }

  return 'unknown'
}

/** 是否计入统计：只有明确的「其他」不算，未知按算 */
export function countsInStats(scale: DungeonScale): boolean {
  return scale !== 'other'
}
