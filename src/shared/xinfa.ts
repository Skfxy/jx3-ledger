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
  { name: '孤锋诀', school: '刀宗', id: '10698' },
  { name: '山海心诀', school: '万灵山庄', id: '10756' },
  { name: '周天功', school: '段氏', id: '10786' },
  { name: '幽罗引', school: '无相楼', id: '10821' }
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

/**
 * 茗伊角色统计库 `DungeonInfo.force` 的门派编号 → 门派名。
 *
 * 真机实测（2026-12-16，全机战斗日志里 `{...,"名字",force,心法ID,...}` 逐条对出来的）：
 * force 是门派不是心法——同门派两个心法共用一个数（如 10 = 明教，焚影圣诀/明尊琉璃体都是 10）。
 * 编号是游戏内部枚举，有跳号（10 之后跳到 21，25 之后跳到 211）；资料片可能变动，
 * 只用来给角色预填心法，不当作权威。
 */
export const FORCE_SCHOOL: Record<number, string> = {
  0: '无相楼', // 流派心法 幽罗引（全门派可学），真机素霏 force=0、战斗日志心法 ID 10821
  1: '少林',
  2: '万花',
  3: '天策',
  4: '纯阳',
  5: '七秀',
  6: '五毒',
  7: '唐门',
  8: '藏剑',
  9: '丐帮',
  10: '明教',
  21: '苍云',
  22: '长歌',
  23: '霸刀',
  24: '蓬莱',
  25: '凌雪阁',
  211: '衍天宗',
  212: '药宗',
  213: '刀宗',
  214: '万灵山庄',
  215: '段氏'
}

/** force 对应的门派名；不认识的编号返回 null */
export function schoolOfForce(force: number): string | null {
  return FORCE_SCHOOL[force] ?? null
}

/** 这个 force 可能是哪些心法：单心法门派只有 1 个，双心法门派 2 个；不认识返回空数组 */
export function xinfaCandidatesByForce(force: number): string[] {
  const school = FORCE_SCHOOL[force]
  if (!school) return []
  return XINFA_LIST.filter((item) => item.school === school).map((item) => item.name)
}

/** 心法 ID（魔盒 ID = 游戏内的心法 ID，也是 `.jcl` 实体行第 4 个字段）反查心法名 */
export function xinfaById(id: string | number): string | null {
  const hit = XINFA_LIST.find((item) => item.id === String(id))
  return hit ? hit.name : null
}
