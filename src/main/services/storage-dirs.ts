import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 应用数据目录的分层（E01 补充修复）。
 *
 * 真机反馈：测试者在**安装目录**里找 tmp / sources / logs，找不到就以为功能没工作。
 * 根因有两个，这里一次修掉：
 * - 数据本来就在 `%APPDATA%\jx3-ledger`，但界面没有入口，文档一句"自动创建"不够；
 * - tmp / sources 是懒创建，没抓到文件时目录不存在，看起来像"根本没跑"。
 *
 * 所以启动时就把四个子目录建好：目录存在本身就是"程序已经就位"的证据，
 * 用户点"打开数据目录"看到的也不再是空文件夹。
 */

/** 应用数据目录下的固定子目录，顺序即界面展示顺序 */
export const DATA_SUBDIRS = ['logs', 'reports', 'tmp', 'sources'] as const

export type DataSubdir = (typeof DATA_SUBDIRS)[number]

export interface DataDirsResult {
  base: string
  /** 建成功的子目录绝对路径 */
  created: string[]
  /** 建失败的子目录名与原因，交给调用方记日志，绝不抛出去阻断启动 */
  failed: Array<{ name: DataSubdir; error: string }>
}

/** 幂等：重复调用只是再走一次 mkdir(recursive) */
export function ensureDataDirs(baseDir: string): DataDirsResult {
  const created: string[] = []
  const failed: DataDirsResult['failed'] = []

  for (const name of DATA_SUBDIRS) {
    const path = join(baseDir, name)
    try {
      mkdirSync(path, { recursive: true })
      created.push(path)
    } catch (error) {
      failed.push({ name, error: error instanceof Error ? error.message : String(error) })
    }
  }

  return { base: baseDir, created, failed }
}
