/**
 * 账本页示例数据（临时）。
 *
 * 目的只有一个：在没有真实入库之前先把"列该怎么排、金额怎么对齐、心法图标怎么放"调出来。
 * 全部是硬编码，不写库、不读库；M2 接上真实数据后整份删除。
 */

export type MockRaidStatus = 'confirmed' | 'draft' | 'excluded'
export type MockRaidSource = 'auto' | 'manual'

export interface LedgerRow {
  id: number
  character: string
  /** 门派 */
  school: string
  /** 心法：决定列表里显示哪个图标 */
  xinfa: string
  server: string
  dungeon: string
  difficulty: string
  playerCount: number
  /** 金 */
  income: number
  /** 金 */
  expense: number
  /** 金，正为赚负为亏（与 income - expense 一致） */
  net: number
  /** ISO 时间 */
  startedAt: string
  status: MockRaidStatus
  source: MockRaidSource
}

export const MOCK_ROWS: LedgerRow[] = [
  {
    id: 1,
    character: '叶知秋',
    school: '藏剑',
    xinfa: '山居剑意',
    server: '梦江南',
    dungeon: '冷龙峰',
    difficulty: '英雄',
    playerCount: 25,
    income: 18600,
    expense: 3200,
    net: 15400,
    startedAt: '2026-12-06T21:12:00+08:00',
    status: 'confirmed',
    source: 'auto'
  },
  {
    id: 2,
    character: '沈青璃',
    school: '七秀',
    xinfa: '云裳心经',
    server: '梦江南',
    dungeon: '冷龙峰',
    difficulty: '英雄',
    playerCount: 25,
    income: 9200,
    expense: 2800,
    net: 6400,
    startedAt: '2026-12-06T20:05:00+08:00',
    status: 'confirmed',
    source: 'auto'
  },
  {
    id: 3,
    character: '顾长歌',
    school: '长歌',
    xinfa: '莫问',
    server: '蝶恋花',
    dungeon: '白帝城',
    difficulty: '普通',
    playerCount: 10,
    income: 4200,
    expense: 900,
    net: 3300,
    startedAt: '2026-12-05T22:40:00+08:00',
    status: 'confirmed',
    source: 'auto'
  },
  {
    id: 4,
    character: '叶知秋',
    school: '藏剑',
    xinfa: '山居剑意',
    server: '梦江南',
    dungeon: '雷域大泽',
    difficulty: '英雄',
    playerCount: 25,
    income: 23800,
    expense: 7600,
    net: 16200,
    startedAt: '2026-12-04T21:30:00+08:00',
    status: 'confirmed',
    source: 'auto'
  },
  {
    id: 5,
    character: '苏问雪',
    school: '苍云',
    xinfa: '分山劲',
    server: '蝶恋花',
    dungeon: '绝情谷',
    difficulty: '英雄',
    playerCount: 25,
    income: 3100,
    expense: 4800,
    net: -1700,
    startedAt: '2026-12-03T20:55:00+08:00',
    status: 'confirmed',
    source: 'auto'
  },
  {
    id: 6,
    character: '沈青璃',
    school: '七秀',
    xinfa: '云裳心经',
    server: '梦江南',
    dungeon: '魔盒',
    difficulty: '普通',
    playerCount: 10,
    income: 0,
    expense: 0,
    net: 0,
    startedAt: '2026-12-02T23:10:00+08:00',
    status: 'draft',
    source: 'auto'
  },
  {
    id: 7,
    character: '白无咎',
    school: '刀宗',
    xinfa: '孤锋诀',
    server: '梦江南',
    dungeon: '冷龙峰',
    difficulty: '普通',
    playerCount: 25,
    income: 5400,
    expense: 1200,
    net: 4200,
    startedAt: '2026-12-01T19:45:00+08:00',
    status: 'confirmed',
    source: 'manual'
  },
  {
    id: 8,
    character: '苏问雪',
    school: '苍云',
    xinfa: '分山劲',
    server: '蝶恋花',
    dungeon: '测试团',
    difficulty: '—',
    playerCount: 10,
    income: 1200,
    expense: 0,
    net: 1200,
    startedAt: '2026-11-29T21:00:00+08:00',
    status: 'excluded',
    source: 'manual'
  },
  {
    id: 9,
    character: '苏小满',
    school: '五毒',
    xinfa: '毒经',
    server: '梦江南',
    dungeon: '白帝城',
    difficulty: '英雄',
    playerCount: 10,
    income: 2600,
    expense: 600,
    net: 2000,
    startedAt: '2026-11-28T20:20:00+08:00',
    status: 'confirmed',
    source: 'auto'
  }
]
