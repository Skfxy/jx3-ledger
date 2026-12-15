import type { ChatRow } from '@main/services/chatlog-reader'
import { parseSelfPurchase, parseTrade } from '@main/services/chatlog-parse'

/**
 * 本角色身份探测（E02-S8）。
 *
 * 为什么需要：聊天库是**账号级**的，同一个 `user_global_id` 下挂多个角色（真机上素霏与叶无念
 * 共用一个 `chatlog_beb1fc.v2.db`，库里有「同阵营账号共享…向[素霏]发放」的凭据）。
 * 把某个角色名写死，换角色那天就会把两个角色的钱记到一个人头上。
 *
 * 两个探针：
 *
 * A. 同秒配对（主，最硬）：系统说「你」的那位，和房间广播里点名的那位是同一事件。
 *    `MSG_SYS 你花费[3000金]购买了[凌峦囊]`
 *    `MSG_ROOM [叶无念·梦江南]花费[3000金]购买了[凌峦囊]`   ← 同一秒、同物品、同金额
 *
 * B. `talker` 投票（辅，只在脱敏生效后可用）：脱敏会把**别人**的 `talker` 抹成 `……`，
 *    所以库里唯一还留着真名的就是自己。未脱敏的旧库里满屏真名，这一路必须禁用。
 *
 * 一个反例要记住：`MSG_WHISPER` 的 `talker` 存的是**对话对方**，永远不能当自己。
 */

export interface SelfName {
  name: string
  /** 区服；只从 `名字·区服` 这种写法里取，取不到就是 null */
  server: string | null
}

/** 脱敏后他人的 `talker` 占位符 */
export const MASK_TOKEN = '……'
/** 出现这么多条 `……` 才认为脱敏生效，探针 B 才敢用 */
const MASK_THRESHOLD = 3
/** 配对窗口：同一事件的两条消息偶尔差 1 秒 */
const PAIR_WINDOW_SECONDS = 2
/** 待配对的「你花费」保留多久 */
const PENDING_TTL_SECONDS = 10
/** 探针 B 至少要被同一个人命中几次才采纳 */
const VOTE_THRESHOLD = 2

/** 会把自己的名字写进 `talker` 的频道；whisper 不在其中 */
const SELF_CHANNELS = new Set(['MSG_TEAM', 'MSG_ROOM', 'MSG_SAY', 'MSG_BATTLE', 'MSG_GROUP', 'MSG_HELP'])

interface PendingPurchase {
  time: number
  item: string
  gold: number
}

interface KeyState {
  masked: number
  votes: Map<string, number>
  strong: SelfName | null
  weak: SelfName | null
  pending: PendingPurchase[]
}

function blankState(): KeyState {
  return { masked: 0, votes: new Map(), strong: null, weak: null, pending: [] }
}

/**
 * `叶无念·梦江南` → { name: '叶无念', server: '梦江南' }
 * `叶无念` → { name: '叶无念', server: null }
 * `……` / `***` / 空 → null
 */
export function splitTalker(raw: string): SelfName | null {
  const text = (raw ?? '').trim()
  if (!text || text === MASK_TOKEN || /^\*+$/.test(text) || text.includes('***')) return null
  const parts = text.split('·')
  const head = parts[0] ?? ''
  const name = (head.split('@')[0] ?? head).trim()
  if (!name) return null
  const server = parts.length > 1 ? parts[parts.length - 1].trim() : ''
  return { name, server: server || null }
}

export class SelfIdentity {
  private states = new Map<string, KeyState>()
  private confirmed = new Map<string, SelfName>()

  /** 当前已确认的本角色；没探测到返回 null */
  get(characterKey: string): SelfName | null {
    return this.confirmed.get(characterKey) ?? null
  }

  /**
   * 逐行喂入；确认到新身份（首次或变更）时返回它，否则返回 null。
   * 调用方据此广播一次 `identity` 信号，不用每行都发。
   */
  observe(characterKey: string, row: ChatRow): SelfName | null {
    const state = this.states.get(characterKey) ?? blankState()
    this.states.set(characterKey, state)

    if ((row.talker ?? '').trim() === MASK_TOKEN) state.masked += 1

    this.matchPurchasePair(state, row)
    this.voteFromTalker(state, row)

    const resolved = state.strong ?? (this.hasEnoughVotes(state) ? state.weak : null)
    if (!resolved) return null
    const previous = this.confirmed.get(characterKey)
    if (previous && previous.name === resolved.name && previous.server === resolved.server) return null
    this.confirmed.set(characterKey, resolved)
    return resolved
  }

  /** 探针 A：`你花费` 与同秒的房间成交配对 */
  private matchPurchasePair(state: KeyState, row: ChatRow): void {
    if (row.type === 'MSG_SYS') {
      const purchase = parseSelfPurchase(row.text)
      if (!purchase) return
      state.pending.push({ time: row.time, item: purchase.item, gold: purchase.gold })
      const cutoff = row.time - PENDING_TTL_SECONDS
      state.pending = state.pending.filter((item) => item.time >= cutoff)
      return
    }

    const trade = parseTrade(row.text)
    if (!trade) return
    const hit = state.pending.find(
      (item) =>
        Math.abs(item.time - row.time) <= PAIR_WINDOW_SECONDS &&
        item.item === trade.item &&
        item.gold === trade.gold
    )
    if (!hit) return
    state.strong = splitTalker(row.talker) ?? { name: trade.buyer, server: null }
  }

  /** 探针 B：脱敏生效后，`talker` 里唯一还留着的真名就是自己 */
  private voteFromTalker(state: KeyState, row: ChatRow): void {
    if (state.masked < MASK_THRESHOLD) return
    if (!SELF_CHANNELS.has(row.type)) return
    const self = splitTalker(row.talker)
    if (!self) return
    const key = `${self.name}|${self.server ?? ''}`
    state.votes.set(key, (state.votes.get(key) ?? 0) + 1)
    const top = this.topVote(state)
    if (top) state.weak = top
  }

  private hasEnoughVotes(state: KeyState): boolean {
    const top = this.topVote(state)
    if (!top) return false
    return (state.votes.get(`${top.name}|${top.server ?? ''}`) ?? 0) >= VOTE_THRESHOLD
  }

  private topVote(state: KeyState): SelfName | null {
    let best: SelfName | null = null
    let bestCount = 0
    for (const [key, count] of state.votes) {
      if (count <= bestCount) continue
      const [name, server] = key.split('|')
      best = { name, server: server || null }
      bestCount = count
    }
    return best
  }
}