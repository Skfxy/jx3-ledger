import { describe, expect, it } from 'vitest'
import { formatAutoRecordedMessage } from '@shared/auto-record'
import {
  AUTO_RECORD_NOTIFY_WINDOW_MS,
  resolveAutoRecordedNotification
} from '@main/services/chatlog-runtime'

const NOW = 1_800_000_000_000

describe('自动记账成功提示规则', () => {
  it('实时新建的账本才触发提示，并带角色名与副本名', () => {
    const payload = resolveAutoRecordedNotification(
      {
        action: 'created',
        raidId: 12,
        characterName: '叶无念',
        dungeonName: '25人英雄洛阳之战',
        eventAt: NOW / 1000 - 5
      },
      NOW,
      new Set()
    )
    expect(payload).toMatchObject({
      raidId: 12,
      characterName: '叶无念',
      dungeonName: '25人英雄洛阳之战'
    })
  })

  it('历史补账超过时间窗不提示', () => {
    const payload = resolveAutoRecordedNotification(
      {
        action: 'created',
        raidId: 13,
        characterName: '叶无念',
        dungeonName: '25人英雄洛阳之战',
        eventAt: NOW / 1000 - AUTO_RECORD_NOTIFY_WINDOW_MS / 1000 - 1
      },
      NOW,
      new Set()
    )
    expect(payload).toBeNull()
  })

  it('更新既有账本（尾巴支出/重算）不提示', () => {
    const payload = resolveAutoRecordedNotification(
      {
        action: 'updated',
        raidId: 12,
        characterName: '叶无念',
        dungeonName: '25人英雄洛阳之战',
        eventAt: NOW / 1000
      },
      NOW,
      new Set()
    )
    expect(payload).toBeNull()
  })

  it('同一条账本只提示一次', () => {
    const payload = resolveAutoRecordedNotification(
      {
        action: 'created',
        raidId: 12,
        characterName: '叶无念',
        dungeonName: '25人英雄洛阳之战',
        eventAt: NOW / 1000
      },
      NOW,
      new Set([12])
    )
    expect(payload).toBeNull()
  })

  it('提示文案包含角色名、副本名与「请查收」', () => {
    expect(
      formatAutoRecordedMessage({ characterName: '叶无念', dungeonName: '25人英雄洛阳之战' })
    ).toBe('叶无念 · 25人英雄洛阳之战 已成功记录账本，请查收')
    expect(formatAutoRecordedMessage({ characterName: '', dungeonName: '' })).toBe(
      '未知角色 · 未知副本 已成功记录账本，请查收'
    )
  })
})