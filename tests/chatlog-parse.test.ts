import { describe, expect, it } from 'vitest'
import {
  GOLD_PER_BRICK,
  describeDungeon,
  isRaidStart,
  isSettleSignal,
  isWageGain,
  normalizeName,
  parseAuctionStart,
  parseDungeonFromAllocation,
  parseDungeonFromTreasure,
  parseDungeonFromVault,
  parseDungeonFromWound,
  parseGoldCost,
  parseMoneyGain,
  parseSelfPurchase,
  parseSettlement,
  parseSubsidy,
  parseTrade
} from '@main/services/chatlog-parse'

/**
 * 样本全部是 2026-12-09 真机聊天库里的原文（逐字抄录），
 * 不是构造句：这条用例的用处就是防止正则被"顺手改宽松"以后误杀。
 */

const HERO_SETTLEMENT =
  '[房间][很硬的盾·幽月轮]：拍团目前总收入为：705500金，补贴总费用：12500金， 实际可用分配金额：693000金， 分配人数：25， 每人底薪：27720金。'
const NORMAL_SETTLEMENT =
  '[房间][罗大憾·梦江南]：拍团目前总收入为：150700金，补贴总费用：0金， 实际可用分配金额：150700金， 分配人数：21， 每人底薪：7176金。'
const RECALC_SETTLEMENT =
  '[房间][胤山·幽月轮]：拍团目前总收入为：733800金，补贴总费用：137000金， 实际可用分配金额：596800金， 分配人数：25， 每人底薪：23872金。'

describe('parseSettlement', () => {
  it('解析英雄场结算', () => {
    expect(parseSettlement(HERO_SETTLEMENT)).toEqual({
      totalGold: 705500,
      subsidyGold: 12500,
      payableGold: 693000,
      headCount: 25,
      baseGold: 27720
    })
  })

  it('解析普通场结算', () => {
    expect(parseSettlement(NORMAL_SETTLEMENT)).toEqual({
      totalGold: 150700,
      subsidyGold: 0,
      payableGold: 150700,
      headCount: 21,
      baseGold: 7176
    })
  })

  it('同一场重算：后一条覆盖前一条', () => {
    expect(parseSettlement(RECALC_SETTLEMENT)).toEqual({
      totalGold: 733800,
      subsidyGold: 137000,
      payableGold: 596800,
      headCount: 25,
      baseGold: 23872
    })
  })

  it('空格与全半角冒号都容忍', () => {
    const compact = '拍团目前总收入为:705500金,补贴总费用:12500金,实际可用分配金额:693000金,分配人数:25,每人底薪:27720金。'
    expect(parseSettlement(compact)?.baseGold).toBe(27720)
  })

  it('字段缺失不返回半个对象', () => {
    expect(parseSettlement('拍团目前总收入为：705500金，分配人数：25')).toBeNull()
  })
})

describe('parseMoneyGain', () => {
  it('工资到账是纯数字', () => {
    expect(parseMoneyGain('你获得：2772000。')).toBe(2772000)
    expect(parseMoneyGain('你获得：717600')).toBe(717600)
    expect(parseMoneyGain('你获得：1000。')).toBe(1000)
  })

  it('拾取物品不算金币', () => {
    expect(parseMoneyGain('你获得：[苍生·五气归元丹] × 4。')).toBeNull()
    expect(parseMoneyGain('你获得：[风语·坠宵熔锭（内攻）] × 4。')).toBeNull()
  })

  it('聊天栏渲染出的金银铜写法也能折算成分', () => {
    expect(parseMoneyGain('你获得：970 金 0 银 0 铜。')).toBe(97000)
    expect(parseMoneyGain('你获得：1 金 2 银 3 铜')).toBe(102)
  })

  it('工资 = 底薪 × 100 分，两条实测都吻合', () => {
    const hero = parseSettlement(HERO_SETTLEMENT)
    const normal = parseSettlement(NORMAL_SETTLEMENT)
    expect(hero && isWageGain(hero, 2772000)).toBe(true)
    expect(normal && isWageGain(normal, 717600)).toBe(true)
    // 普通场那条杂项到账（128081038）不该被当成工资
    expect(normal && isWageGain(normal, 128081038)).toBe(false)
  })
})

describe('parseGoldCost', () => {
  it('普通写法', () => {
    expect(parseGoldCost('5000金')).toBe(5000)
    expect(parseGoldCost('0金')).toBe(0)
  })

  it('金砖按 10000 金折算（12-09 那场总收入 150700 逐分相等校准）', () => {
    expect(GOLD_PER_BRICK).toBe(10000)
    expect(parseGoldCost('3金砖')).toBe(30000)
    expect(parseGoldCost('1金砖2000金')).toBe(12000)
    expect(parseGoldCost('2金砖1000金')).toBe(21000)
  })

  it('认不出来的不猜', () => {
    expect(parseGoldCost('若干')).toBeNull()
    expect(parseGoldCost('')).toBeNull()
  })
})

describe('parseTrade', () => {
  it('房间频道的成交', () => {
    expect(
      parseTrade('[房间][区长·剑胆琴心]：[区长·剑胆琴心]花费[2000金]购买了[朴磐囊]')
    ).toEqual({
      buyer: '区长',
      item: '朴磐囊',
      gold: 2000,
      rawCost: '2000金'
    })
  })

  it('金砖成交', () => {
    const trade = parseTrade('[房间][某甲·梦江南]：[某甲·梦江南]花费[1金砖2000金]购买了[泽天陨铁]')
    expect(trade?.gold).toBe(12000)
    expect(trade?.buyer).toBe('某甲')
  })

  it('没带房间前缀的句子不算账', () => {
    expect(parseTrade('某某花费[2000金]购买了[朴磐囊]')).toBeNull()
  })

  it('全服公告不是本场成交', () => {
    const broadcast =
      '恭喜浩气盟侠士“悲伤星期四@唯我独尊·梦江南”以20万7264金高价夺得竞拍战利品[泽天陨铁]，可喜可贺！'
    expect(parseTrade(broadcast)).toBeNull()
  })
})

describe('parseAuctionStart / parseSubsidy', () => {
  it('上架', () => {
    expect(parseAuctionStart('[房间][很硬的盾·幽月轮]：[夕迟指环]开始拍卖')).toEqual({
      speaker: '很硬的盾',
      item: '夕迟指环'
    })
  })

  it('补贴（含金砖写法）', () => {
    expect(
      parseSubsidy('[房间][很硬的盾·幽月轮]：本次分配确认：[熏儿]的补贴为[500金]。')
    ).toEqual({ character: '熏儿', gold: 500, rawCost: '500金' })
    expect(
      parseSubsidy('[房间][很硬的盾·幽月轮]：本次分配确认：[很硬的盾]的补贴为[1金砖2000金]。')?.gold
    ).toBe(12000)
  })
})

describe('normalizeName', () => {
  it('去掉区服后缀与跨服后缀', () => {
    expect(normalizeName('悲伤星期四@唯我独尊·梦江南')).toBe('悲伤星期四')
    expect(normalizeName('区长·剑胆琴心')).toBe('区长')
    expect(normalizeName('很硬的盾')).toBe('很硬的盾')
  })
})

describe('副本名来源', () => {
  it('团队受伤喊话带人数与难度', () => {
    const ref = parseDungeonFromWound(
      '[团队][方栀意·梦江南]：我在 25人英雄洛阳之战 被【阿史那承庆】击伤了'
    )
    expect(ref).toEqual({
      name: '25人英雄洛阳之战',
      base: '洛阳之战',
      playerCount: 25,
      difficulty: '英雄',
      rank: 3
    })
  })

  it('野外 / 同盟的受伤喊话不算副本', () => {
    expect(parseDungeonFromWound('[团队][叶落时花]：我在 苍山洱海 被【鹦语四级】击伤了')).toBeNull()
    expect(parseDungeonFromWound('[同盟][问心有愧]：我在 恶人谷 被【丁丁】击伤了')).toBeNull()
  })

  it('秘境宝箱只认副本，代币与箱子排掉', () => {
    expect(parseDungeonFromTreasure('你获得：[秘境宝藏·普通洛阳之战]。')).toMatchObject({
      name: '普通洛阳之战',
      base: '洛阳之战',
      difficulty: '普通',
      rank: 1
    })
    expect(parseDungeonFromTreasure('你获得：[秘境宝藏·武林通鉴]。')).toBeNull()
    expect(parseDungeonFromTreasure('你获得：[秘境宝藏·通关宝箱]。')).toBeNull()
  })

  it('「秘境宝藏碎片」写法同样能取到副本名', () => {
    // 真机 12-08 那场：全团每人一条碎片，副本名就在碎片后面
    expect(
      parseDungeonFromTreasure('小哒凌·唯我独尊获得：[秘境宝藏碎片·英雄洛阳之战]。')
    ).toMatchObject({ name: '英雄洛阳之战', base: '洛阳之战', difficulty: '英雄' })
    expect(parseDungeonFromTreasure('某人获得：[秘境宝藏碎片·武林通鉴]。')).toBeNull()
  })

  it('describeDungeon 拆不出前缀时原样返回', () => {
    expect(describeDungeon('洛阳之战')).toMatchObject({ base: '洛阳之战', difficulty: null })
  })
})

/**
 * 2026-12-14 脱敏后新增的四个解析点，样本同样逐字抄自真机库。
 */
describe('脱敏后的第一人称消息', () => {
  it('进本：拍团分配模式', () => {
    expect(isRaidStart('目前队伍分配模式为：拍团分配。')).toBe(true)
    expect(isRaidStart('目前队伍分配模式为：个人拾取。')).toBe(false)
  })

  it('结算信号：发工资提示 / 发起收入分配', () => {
    expect(isSettleSignal('离线和携带金钱即将达到上限的队友，将通过邮件发放工资。')).toBe(true)
    expect(
      isSettleSignal('分配者正发起收入分配，不在相同场景者无法投票，倒计时结束后默认反对。')
    ).toBe(true)
    expect(isSettleSignal('你获得：1688800。')).toBe(false)
  })

  it('本角色实付：三种金额写法都要认', () => {
    expect(parseSelfPurchase('你花费[3000金]购买了[凌峦囊]（若侠士背包已满或该物品已达上限，请整理背包后再进行拾取）')).toMatchObject({
      item: '凌峦囊',
      gold: 3000,
      rawCost: '3000金'
    })
    expect(parseSelfPurchase('你花费[1金砖]购买了[元元衣·霸刀]')?.gold).toBe(10000)
    expect(parseSelfPurchase('你花费[1金砖2000金]购买了[泽天陨铁]')?.gold).toBe(12000)
  })

  it('别人的成交不是我的支出', () => {
    expect(parseSelfPurchase('[叶无念·梦江南]花费[3000金]购买了[凌峦囊]')).toBeNull()
    expect(parseSelfPurchase('你获得了[遗失的尊敬]。')).toBeNull()
  })

  it('队内神兵玉匣分配带副本名', () => {
    expect(
      parseDungeonFromAllocation('分配者将：[神兵玉匣·英雄洛阳之战·急]分配给只渔·乾坤一掷。')
    ).toMatchObject({ name: '英雄洛阳之战', base: '洛阳之战', difficulty: '英雄' })
    // 别的物品不带副本名，别硬猜
    expect(parseDungeonFromAllocation('分配者将：[五级五行石]分配给只渔·乾坤一掷。')).toBeNull()
    expect(parseDungeonFromAllocation('分配者将：[夕迟指环]分配给只渔·乾坤一掷。')).toBeNull()
  })

  it('拍团箱子的三段式名字才是副本名', () => {
    expect(
      parseDungeonFromVault('[房间][列车·乾坤一掷]：[神兵玉匣·英雄洛阳之战·急]开始拍卖')
    ).toMatchObject({ name: '英雄洛阳之战', difficulty: '英雄' })
    // 两段式是装备名（元元腰带），不能当成副本
    expect(
      parseDungeonFromVault('[房间][梓谣·破阵子]：[梓谣·破阵子]以[1金砖2000金]叫价[神兵玉匣·元元腰带]')
    ).toBeNull()
  })
})



