import { schoolOfXinfaName } from '@shared/xinfa'

/**
 * 门派矢量图标（本地 SVG，运行时不联网）。
 *
 * 来源：剑网3魔盒矢量库 https://www.jx3box.com/app/design/vector
 * 直链格式 `https://cdn.jx3box.com/design/vector/school/<门派ID>.svg`，
 * 由 `scripts/fetch-school-icons.mjs` 拉到本地。
 *
 * `CurrentRoleInfo.school` 实际存的是心法名（如「傲血战意」），这里统一归一到门派
 * （如「天策」）再映射图标；也兼容直接传入门派名。
 */

/** 项目内门派名 → 魔盒矢量库门派 ID */
const SCHOOL_ID: Record<string, string> = {
  天策: '1',
  万花: '2',
  纯阳: '3',
  七秀: '4',
  少林: '5',
  藏剑: '6',
  丐帮: '7',
  明教: '8',
  五毒: '9',
  唐门: '10',
  苍云: '18',
  长歌: '19',
  霸刀: '20',
  蓬莱: '21',
  凌雪阁: '22',
  衍天宗: '23',
  药宗: '24',
  刀宗: '26',
  万灵山庄: '29',
  段氏: '38',
  无相楼: '39'
}

const FILES = import.meta.glob<string>('../assets/school/*.svg', {
  eager: true,
  import: 'default'
})

const URL_BY_ID: Record<string, string> = {}
for (const [path, url] of Object.entries(FILES)) {
  const match = /(\d+)\.svg$/.exec(path)
  if (match?.[1]) URL_BY_ID[match[1]] = url
}

/** 心法名（或门派名）→ 门派名；无法识别返回空串 */
export function normalizeSchoolName(name?: string | null): string {
  const value = name?.trim()
  if (!value) return ''
  const fromXinfa = schoolOfXinfaName(value)
  if (fromXinfa) return fromXinfa
  return value in SCHOOL_ID ? value : ''
}

/** 心法名（或门派名）→ 本地白色矢量门派图标 URL；无法识别返回 null */
export function schoolIconUrl(name?: string | null): string | null {
  const school = normalizeSchoolName(name)
  const id = school ? SCHOOL_ID[school] : undefined
  return id ? (URL_BY_ID[id] ?? null) : null
}