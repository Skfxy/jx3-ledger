import { describe, expect, it } from 'vitest'
import type { ChatRow } from '@main/services/chatlog-reader'
import { MASK_TOKEN, SelfIdentity, splitTalker } from '@main/services/chatlog-identity'

/**
 * 身份探测的两条路都要各自站得住：
 * A 同秒配对（新旧库都能用）；B `talker` 投票（只在脱敏生效后启用）。
 */

const KEY = '432345564259376294@zhcn_hd'

function row(type: string, time: number, talker: string, text: string): ChatRow {
  return { type, time, talker, text }
}

describe('splitTalker', () => {
  it('拆名字与区服', () => {
    expect(splitTalker('叶无念·梦江南')).toEqual({ name: '叶无念', server: '梦江南' })
    expect(splitTalker('叶无念')).toEqual({ name: '叶无念', server: null })
    expect(splitTalker('悲伤星期四@唯我独尊·梦江南')).toEqual({
      name: '悲伤星期四',
      server: '梦江南'
    })
  })

  it('省略号与星号不算名字', () => {
    expect(splitTalker(MASK_TOKEN)).toBeNull()
    expect(splitTalker('***')).toBeNull()
    expect(splitTalker('')).toBeNull()
  })
})

describe('探针 A：同秒配对', () => {
  it('「你花费」与同秒的房间广播配对出本角色', () => {
    const identity = new SelfIdentity()
    expect(
      identity.observe(KEY, row('MSG_SYS', 1797260021, '', '你花费[3000金]购买了[凌峦囊]'))
    ).toBeNull()
    const resolved = identity.observe(
      KEY,
      row('MSG_ROOM', 1797260021, '叶无念·梦江南', '[房间][叶无念·梦江南]：[叶无念·梦江南]花费[3000金]购买了[凌峦囊]')
    )
    expect(resolved).toEqual({ name: '叶无念', server: '梦江南' })
    expect(identity.get(KEY)).toEqual({ name: '叶无念', server: '梦江南' })
  })

  it('物品或金额对不上就不算', () => {
    const identity = new SelfIdentity()
    identity.observe(KEY, row('MSG_SYS', 100, '', '你花费[3000金]购买了[凌峦囊]'))
    expect(
      identity.observe(KEY, row('MSG_ROOM', 100, '某甲·梦江南', '[房间][某甲·梦江南]：[某甲·梦江南]花费[2000金]购买了[凌峦囊]'))
    ).toBeNull()
    expect(
      identity.observe(KEY, row('MSG_ROOM', 100, '某甲·梦江南', '[房间][某甲·梦江南]：[某甲·梦江南]花费[3000金]购买了[朴磐囊]'))
    ).toBeNull()
  })

  it('差两秒以内还算同一事件，超过就不配', () => {
    const near = new SelfIdentity()
    near.observe(KEY, row('MSG_SYS', 100, '', '你花费[1000金]购买了[苍黎帽·明教]'))
    expect(
      near.observe(KEY, row('MSG_ROOM', 102, '叶无念', '[房间][叶无念]：[叶无念]花费[1000金]购买了[苍黎帽·明教]'))
    ).toEqual({ name: '叶无念', server: null })

    const far = new SelfIdentity()
    far.observe(KEY, row('MSG_SYS', 100, '', '你花费[1000金]购买了[苍黎帽·明教]'))
    expect(
      far.observe(KEY, row('MSG_ROOM', 130, '叶无念', '[房间][叶无念]：[叶无念]花费[1000金]购买了[苍黎帽·明教]'))
    ).toBeNull()
  })

  it('同一个角色不重复上报，换角色才上报', () => {
    const identity = new SelfIdentity()
    identity.observe(KEY, row('MSG_SYS', 100, '', '你花费[1000金]购买了[甲]'))
    expect(identity.observe(KEY, row('MSG_ROOM', 100, '叶无念', '[房间][叶无念]：[叶无念]花费[1000金]购买了[甲]'))).toEqual({
      name: '叶无念',
      server: null
    })
    identity.observe(KEY, row('MSG_SYS', 200, '', '你花费[1000金]购买了[乙]'))
    expect(identity.observe(KEY, row('MSG_ROOM', 200, '叶无念', '[房间][叶无念]：[叶无念]花费[1000金]购买了[乙]'))).toBeNull()
  })
})

describe('探针 B：脱敏后 talker 投票', () => {
  it('未脱敏（talker 全是真名）时这条探针禁用', () => {
    const identity = new SelfIdentity()
    for (let i = 0; i < 10; i += 1) {
      identity.observe(KEY, row('MSG_TEAM', 100 + i, '某甲·梦江南', '走吧'))
    }
    expect(identity.get(KEY)).toBeNull()
  })

  it('脱敏生效后，反复出现的真名就是自己', () => {
    const identity = new SelfIdentity()
    for (let i = 0; i < 4; i += 1) {
      identity.observe(KEY, row('MSG_TEAM', 100 + i, MASK_TOKEN, '***'))
    }
    identity.observe(KEY, row('MSG_TEAM', 200, '素霏·梦江南', '走了'))
    const resolved = identity.observe(KEY, row('MSG_TEAM', 201, '素霏·梦江南', '等我'))
    expect(resolved).toEqual({ name: '素霏', server: '梦江南' })
  })

  it('私聊的 talker 是对方，永不采信', () => {
    const identity = new SelfIdentity()
    for (let i = 0; i < 4; i += 1) {
      identity.observe(KEY, row('MSG_TEAM', 100 + i, MASK_TOKEN, '***'))
    }
    identity.observe(KEY, row('MSG_WHISPER', 200, '某商人·梦江南', '在吗'))
    identity.observe(KEY, row('MSG_WHISPER', 201, '某商人·梦江南', '收金砖'))
    expect(identity.get(KEY)).toBeNull()
  })

  it('配对探针优先于投票', () => {
    const identity = new SelfIdentity()
    for (let i = 0; i < 4; i += 1) {
      identity.observe(KEY, row('MSG_TEAM', 100 + i, MASK_TOKEN, '***'))
    }
    identity.observe(KEY, row('MSG_TEAM', 200, '素霏·梦江南', 'a'))
    identity.observe(KEY, row('MSG_TEAM', 201, '素霏·梦江南', 'b'))
    identity.observe(KEY, row('MSG_SYS', 300, '', '你花费[1000金]购买了[凌峦囊]'))
    const resolved = identity.observe(
      KEY,
      row('MSG_ROOM', 300, '叶无念·梦江南', '[房间][叶无念·梦江南]：[叶无念·梦江南]花费[1000金]购买了[凌峦囊]')
    )
    expect(resolved).toEqual({ name: '叶无念', server: '梦江南' })
  })
})
