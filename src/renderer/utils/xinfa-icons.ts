import { schoolStyle } from './school-style'

/**
 * 心法图标（本地资源，运行时不联网）。
 *
 * 来源：剑网3魔盒图标库 https://www.jx3box.com/app/design/icon ，直链形如
 * `https://img.jx3box.com/image/xf/<心法ID>.png`，由 `scripts/fetch-xinfa-icons.mjs` 拉到本地。
 * 版权归西山居 / 魔盒，仅作本地界面展示；INV-2 要求零联网，所以绝不在运行时请求图片。
 *
 * 没收录的心法（新门派上线后可能新增）自动退回"门派首字 + 门派色"，不会因为缺图空一块。
 */

interface XinfaMeta {
  /** 心法 ID = 图标文件名 */
  id: string
  /** 所属门派 */
  school: string
}

const XINFA: Record<string, XinfaMeta> = {
  洗髓经: { id: '10002', school: '少林' },
  易筋经: { id: '10003', school: '少林' },
  紫霞功: { id: '10014', school: '纯阳' },
  太虚剑意: { id: '10015', school: '纯阳' },
  花间游: { id: '10021', school: '万花' },
  离经易道: { id: '10028', school: '万花' },
  傲血战意: { id: '10026', school: '天策' },
  铁牢律: { id: '10062', school: '天策' },
  云裳心经: { id: '10080', school: '七秀' },
  冰心诀: { id: '10081', school: '七秀' },
  问水诀: { id: '10144', school: '藏剑' },
  山居剑意: { id: '10145', school: '藏剑' },
  毒经: { id: '10175', school: '五毒' },
  补天诀: { id: '10176', school: '五毒' },
  惊羽诀: { id: '10224', school: '唐门' },
  天罗诡道: { id: '10225', school: '唐门' },
  焚影圣诀: { id: '10242', school: '明教' },
  明尊琉璃体: { id: '10243', school: '明教' },
  笑尘诀: { id: '10268', school: '丐帮' },
  铁骨衣: { id: '10389', school: '苍云' },
  分山劲: { id: '10390', school: '苍云' },
  莫问: { id: '10447', school: '长歌' },
  相知: { id: '10448', school: '长歌' },
  北傲诀: { id: '10464', school: '霸刀' },
  凌海诀: { id: '10533', school: '蓬莱' },
  隐龙诀: { id: '10585', school: '凌雪阁' },
  太玄经: { id: '10615', school: '衍天宗' },
  灵素: { id: '10626', school: '药宗' },
  无方: { id: '10627', school: '药宗' },
  孤锋诀: { id: '10698', school: '刀宗' }
}

/** 构建期把所有图标打成资源，键是文件名（心法 ID） */
const FILES = import.meta.glob<string>('../assets/xinfa/*.png', {
  eager: true,
  import: 'default'
})

const URL_BY_ID: Record<string, string> = {}
for (const [path, url] of Object.entries(FILES)) {
  const match = /(\d+)\.png$/.exec(path)
  if (match?.[1]) URL_BY_ID[match[1]] = url
}

export interface XinfaVisual {
  /** 图标 URL；没收录的心法为 null，调用方退回文字圆点 */
  url: string | null
  /** 退回文字时显示的字符 */
  short: string
  /** 退回文字时的底色（门派色） */
  color: string
  /** 所属门派，没收录时为空串 */
  school: string
}

export function xinfaVisual(xinfa?: string): XinfaVisual {
  const meta = xinfa ? XINFA[xinfa] : undefined
  const style = schoolStyle(meta?.school)
  return {
    url: meta ? (URL_BY_ID[meta.id] ?? null) : null,
    short: style.short,
    color: style.color,
    school: meta?.school ?? ''
  }
}

/** 有些地方只需要门派名（例如按门派筛选），直接从心法反查 */
export function schoolOfXinfa(xinfa?: string): string {
  return (xinfa && XINFA[xinfa]?.school) || ''
}

/**
 * 心法全表，按门派分组给下拉用（人工记账选心法）。
 * 顺序跟本地图标表一致，不额外排序——同门派的几条天然挨在一起。
 */
export const XINFA_OPTIONS: Array<{ name: string; school: string }> = Object.entries(XINFA).map(
  ([name, meta]) => ({ name, school: meta.school })
)
