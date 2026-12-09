/**
 * 启动参数（E01-S8）。
 *
 * 单独成文件是为了能在纯 node 测试里跑：主进程入口 import 了 electron，
 * 一旦把判定逻辑写在 `index.ts` 里，这条规则就只能靠手测。
 */

/** 静默启动：开机自启注册的就是这个参数 */
export const HIDDEN_ARG = '--hidden'

/**
 * 是否静默启动。
 *
 * 只认完整参数，不做前缀匹配——`--hidden-xxx` 之类的意外参数不该改变启动行为。
 */
export function shouldStartHidden(argv: readonly string[]): boolean {
  return argv.includes(HIDDEN_ARG)
}
