import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  startPresence: vi.fn(),
  stopPresence: vi.fn(),
  notifyLedgerChanged: vi.fn(),
  setProvider: vi.fn(),
  getDatabaseHandle: vi.fn(() => ({ db: {} })),
  startSchoolSync: vi.fn(() => ({ stop: vi.fn(), syncNow: vi.fn(() => 0) })),
  startChatlogIngest: vi.fn(),
  stopChatlogIngest: vi.fn(),
  repairPlaceholderCharacters: vi.fn(() => 0),
  pollOnce: vi.fn(() => 0)
}))

vi.mock('@main/ipc/presence', () => ({
  startPresenceWatcher: mocks.startPresence,
  stopPresenceWatcher: mocks.stopPresence
}))
vi.mock('@main/ipc/ledger', () => ({ notifyLedgerChanged: mocks.notifyLedgerChanged }))
vi.mock('@main/ipc/diagnostics', () => ({
  emptyChatlogDiagnostics: () => ({ running: false }),
  setChatlogDiagnosticsProvider: mocks.setProvider
}))
vi.mock('@main/database/runtime', () => ({ getDatabaseHandle: mocks.getDatabaseHandle }))
vi.mock('@main/services/character-school-sync', () => ({
  startSchoolSync: mocks.startSchoolSync
}))
vi.mock('@main/services/chatlog-runtime', () => ({
  startChatlogIngest: mocks.startChatlogIngest,
  stopChatlogIngest: mocks.stopChatlogIngest
}))
vi.mock('@main/services/character-repair', () => ({
  repairPlaceholderCharacters: mocks.repairPlaceholderCharacters
}))
vi.mock('@main/services/auto-record-notify', () => ({ handleAutoRecorded: vi.fn() }))
vi.mock('@main/services/logger', () => ({ logError: vi.fn() }))

const { forceChatlogPoll, isCollectorsRunning, startCollectors, stopCollectors } = await import(
  '@main/services/collectors'
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.startChatlogIngest.mockImplementation(() => ({
    stop: vi.fn(),
    pollOnce: mocks.pollOnce,
    diagnostics: () => ({ running: true })
  }))
})

describe('采集器生命周期', () => {
  it('启动时聊天监听、角色轮询、心法同步一起升起', () => {
    startCollectors('/game/MY#DATA')
    expect(isCollectorsRunning()).toBe(true)
    expect(mocks.repairPlaceholderCharacters).toHaveBeenCalledWith({}, '/game/MY#DATA')
    expect(mocks.startSchoolSync).toHaveBeenCalledTimes(1)
    expect(mocks.startChatlogIngest).toHaveBeenCalledTimes(1)
    expect(mocks.startChatlogIngest.mock.calls[0]?.[0]).toMatchObject({ dataDir: '/game/MY#DATA' })
    expect(mocks.startPresence).toHaveBeenCalledWith('/game/MY#DATA')
    expect(mocks.setProvider).toHaveBeenCalled()
  })

  it('切换目录先停旧监听，再挂新目录', () => {
    startCollectors('/old')
    startCollectors('/new')
    expect(mocks.stopPresence).toHaveBeenCalled()
    expect(mocks.stopChatlogIngest).toHaveBeenCalled()
    expect(mocks.startPresence).toHaveBeenLastCalledWith('/new')
    expect(mocks.startChatlogIngest.mock.calls.at(-1)?.[0]).toMatchObject({ dataDir: '/new' })
  })

  it('游戏退出补扫能拿到当前监听句柄并强制重读', () => {
    startCollectors('/game/MY#DATA')
    forceChatlogPoll(true)
    expect(mocks.pollOnce).toHaveBeenCalledWith(true)
  })

  it('停止后清空全部监听与诊断状态', () => {
    startCollectors('/game/MY#DATA')
    stopCollectors()
    expect(isCollectorsRunning()).toBe(false)
    expect(mocks.stopPresence).toHaveBeenCalled()
    expect(mocks.stopChatlogIngest).toHaveBeenCalled()
    expect(forceChatlogPoll(true)).toBe(0)
  })
})