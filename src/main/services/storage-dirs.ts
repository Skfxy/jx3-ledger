import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 应用数据目录的固定子目录。
 *
 * 当前程序只会写两类文件：错误日志（logs）与环境检测报告（reports）。
 * 启动时就把目录建好，用户点开数据目录能立刻看到程序已经就位。
 */

/** 应用数据目录下的固定子目录，顺序即界面展示顺序 */
export const DATA_SUBDIRS = ['logs', 'reports'] as const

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