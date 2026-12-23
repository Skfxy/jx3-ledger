import type { AutoRecordedPayload } from './types'

/** 自动记账成功提示的统一文案（系统通知与界面提示共用） */
export function formatAutoRecordedMessage(
  payload: Pick<AutoRecordedPayload, 'characterName' | 'dungeonName'>
): string {
  const character = payload.characterName.trim() || '未知角色'
  const dungeon = payload.dungeonName.trim() || '未知副本'
  return `${character} · ${dungeon} 已成功记录账本，请查收`
}