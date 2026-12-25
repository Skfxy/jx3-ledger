import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc-channels'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload?: unknown) => unknown>(),
  startCollectors: vi.fn(),
  stopCollectors: vi.fn(),
  setGameDir: vi.fn(() => ({ ok: true })),
  clearGameDir: vi.fn(() => ({ ok: true }))
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/user-data' },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload?: unknown) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('@main/services/app-config', () => ({
  readConfig: () => ({ version: 2, gameDir: { root: '/game', dataDir: '/game/MY#DATA' } }),
  summarize: (config: unknown) => ({ configured: true, gameDir: config, missing: false }),
  setGameDir: mocks.setGameDir,
  clearGameDir: mocks.clearGameDir
}))
vi.mock('@main/services/game-dir', () => ({
  inspectGameDir: () => ({
    canSave: true,
    dataDir: '/game/MY#DATA',
    characterCount: 1,
    checks: [{ key: 'readable', label: '可读', passed: true, message: '' }],
    message: 'ok'
  }),
  isGameDirAlive: () => true
}))
vi.mock('@main/services/chatlog-runtime', () => ({ isChatlogIngestRunning: () => true }))
vi.mock('@main/services/collectors', () => ({
  startCollectors: mocks.startCollectors,
  stopCollectors: mocks.stopCollectors
}))
vi.mock('@main/services/logger', () => ({ logError: vi.fn() }))
vi.mock('@main/database/runtime', () => ({ initDatabase: vi.fn() }))
vi.mock('@main/window', () => ({ getMainWindow: () => null }))

const { registerConfigIpc } = await import('@main/ipc/config')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handlers.clear()
  registerConfigIpc()
})

describe('保存游戏目录后的采集器启动', () => {
  it('CONFIG_SAVE_GAME_DIR 保存成功后立刻启动完整采集层', () => {
    const handler = mocks.handlers.get(IPC.CONFIG_SAVE_GAME_DIR)
    expect(handler).toBeTruthy()
    const result = handler?.({}, { root: '/game' })
    expect(result).toMatchObject({ ok: true })
    expect(mocks.startCollectors).toHaveBeenCalledWith('/game/MY#DATA')
  })

  it('清除目录时停止全部采集器', () => {
    const handler = mocks.handlers.get(IPC.CONFIG_CLEAR_GAME_DIR)
    expect(handler).toBeTruthy()
    handler?.({})
    expect(mocks.stopCollectors).toHaveBeenCalled()
  })
})