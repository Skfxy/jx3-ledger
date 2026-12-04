/**
 * 数据库入口（占位）。
 *
 * 框架阶段只定义契约，不实现连接。M1 接入 better-sqlite3 后替换这里。
 * 保留这个文件的目的：让依赖方先按接口写代码，避免 M1 时大改调用点。
 */

export interface DatabaseHandle {
  /** 数据库文件绝对路径 */
  readonly filePath: string
  /** 当前 schema 版本 */
  readonly version: number
  close(): void
}

/** M1 实现前调用会抛错，避免出现"看起来能用"的假接口 */
export function openDatabase(_filePath: string): DatabaseHandle {
  throw new Error('[jx3-ledger] 数据库层尚未实现，按 doc/plan.md 在 M1 接入 better-sqlite3')
}
