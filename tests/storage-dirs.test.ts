import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { DATA_SUBDIRS, ensureDataDirs } from '@main/services/storage-dirs'

/**
 * 真机反馈过「在安装目录里找不到 tmp / sources / logs」，
 * 所以这四个目录必须在启动时就存在——目录本身是"程序已就位"的证据。
 */

const made: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jx3-datadirs-'))
  made.push(dir)
  return dir
}

afterEach(() => {
  while (made.length > 0) {
    const dir = made.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('应用数据子目录', () => {
  it('一次建全 logs / reports / tmp / sources', () => {
    const base = tempDir()

    const result = ensureDataDirs(base)

    expect(result.failed).toHaveLength(0)
    expect(result.created).toHaveLength(DATA_SUBDIRS.length)
    for (const name of DATA_SUBDIRS) {
      expect(existsSync(join(base, name))).toBe(true)
    }
  })

  it('重复调用幂等，不报错也不重复建', () => {
    const base = tempDir()
    ensureDataDirs(base)

    const second = ensureDataDirs(base)

    expect(second.failed).toHaveLength(0)
    expect(second.created).toHaveLength(DATA_SUBDIRS.length)
  })

  it('父目录不存在也能一层层建出来', () => {
    const base = join(tempDir(), '还没创建', '再一层')

    const result = ensureDataDirs(base)

    expect(result.failed).toHaveLength(0)
    expect(existsSync(join(base, 'tmp'))).toBe(true)
  })
})
