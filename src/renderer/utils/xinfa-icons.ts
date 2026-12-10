import { XINFA_LIST, type XinfaMeta } from '@shared/xinfa'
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

/** 心法表本身在 shared：主进程要拿同一份当写入白名单，不能两边各抄一遍 */
const XINFA: Record<string, XinfaMeta> = Object.fromEntries(
  XINFA_LIST.map((item) => [item.name, item])
)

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
 * 心法全表，按门派分组给下拉用（人工记账、角色页改心法）。
 * 顺序跟 shared 表一致，不额外排序——同门派的几条天然挨在一起。
 */
export const XINFA_OPTIONS: Array<{ name: string; school: string }> = XINFA_LIST.map(
  ({ name, school }) => ({ name, school })
)
