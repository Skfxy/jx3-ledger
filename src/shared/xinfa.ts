/**
 * 心法总表（主进程与渲染层共用）。
 *
 * 放在 shared 而不是 renderer，是因为主进程要拿它当写入白名单：渲染层传上来
 * 的任何字符串都不能直接进库，否则「心法」列会变成自由文本框，
 * 图标映射、门派配色、按门派筛选全部失效。
 *
 * `id` 是魔盒图标库的心法 ID，也是 `assets/xinfa/<id>.png` 的文件名。
 */
export interface XinfaMeta {
  name: string
  school: string
  id: string
}

export const XINFA_LIST: XinfaMeta[] = [
  { name: '洗髓经', school: '少林', id: '10002' },
  { name: '易筋经', school: '少林', id: '10003' },
  { name: '紫霞功', school: '纯阳', id: '10014' },
  { name: '太虚剑意', school: '纯阳', id: '10015' },
  { name: '花间游', school: '万花', id: '10021' },
  { name: '离经易道', school: '万花', id: '10028' },
  { name: '傲血战意', school: '天策', id: '10026' },
  { name: '铁牢律', school: '天策', id: '10062' },
  { name: '云裳心经', school: '七秀', id: '10080' },
  { name: '冰心诀', school: '七秀', id: '10081' },
  { name: '问水诀', school: '藏剑', id: '10144' },
  { name: '山居剑意', school: '藏剑', id: '10145' },
  { name: '毒经', school: '五毒', id: '10175' },
  { name: '补天诀', school: '五毒', id: '10176' },
  { name: '惊羽诀', school: '唐门', id: '10224' },
  { name: '天罗诡道', school: '唐门', id: '10225' },
  { name: '焚影圣诀', school: '明教', id: '10242' },
  { name: '明尊琉璃体', school: '明教', id: '10243' },
  { name: '笑尘诀', school: '丐帮', id: '10268' },
  { name: '铁骨衣', school: '苍云', id: '10389' },
  { name: '分山劲', school: '苍云', id: '10390' },
  { name: '莫问', school: '长歌', id: '10447' },
  { name: '相知', school: '长歌', id: '10448' },
  { name: '北傲诀', school: '霸刀', id: '10464' },
  { name: '凌海诀', school: '蓬莱', id: '10533' },
  { name: '隐龙诀', school: '凌雪阁', id: '10585' },
  { name: '太玄经', school: '衍天宗', id: '10615' },
  { name: '灵素', school: '药宗', id: '10626' },
  { name: '无方', school: '药宗', id: '10627' },
  { name: '孤锋诀', school: '刀宗', id: '10698' }
]

const BY_NAME = new Map(XINFA_LIST.map((item) => [item.name, item]))

/** 心法名是否在表内：主进程写库前必须过这一关 */
export function isKnownXinfa(name: string): boolean {
  return BY_NAME.has(name)
}

/** 心法反查门派；表外返回空串，调用方自己决定显示什么 */
export function schoolOfXinfaName(name?: string): string {
  return (name && BY_NAME.get(name)?.school) || ''
}
