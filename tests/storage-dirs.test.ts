import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { DATA_SUBDIRS, ensureDataDirs } from '@main/services/storage-dirs'

/** 当前程序只写 logs 与 reports，启动时把这两个目录建好即可 */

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
  it('一次建全 logs / reports，不再创建旧版 tmp / sources', () => {
    const base = tempDir()

    const result = ensureDataDirs(base)

    expect(DATA_SUBDIRS).toEqual(['logs', 'reports'])
    expect(result.failed).toHaveLength(0)
    expect(result.created).toHaveLength(DATA_SUBDIRS.length)
    for (const name of DATA_SUBDIRS) {
      expect(existsSync(join(base, name))).toBe(true)
    }
    expect(existsSync(join(base, 'tmp'))).toBe(false)
    expect(existsSync(join(base, 'sources'))).toBe(false)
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
    expect(existsSync(join(base, 'logs'))).toBe(true)
    expect(existsSync(join(base, 'reports'))).toBe(true)
  })
})