/**
 * 关窗行为判定（E01-S8）。
 *
 * 这条规则一旦写反，用户会遇到两类最讨厌的 bug 之一：
 * 关不掉（永远 hide），或者后台悄悄没了（直接退出）。
 * 所以把它从 `window.ts` 里抽出来，能单测。
 */

export interface CloseContext {
  /** 是否已经决定退出（托盘「退出」或系统关机） */
  quitting: boolean
  /** 托盘是否建起来了 */
  trayAvailable: boolean
}

/**
 * 关窗时该不该收进托盘。
 *
 * - 正在退出 → 不该，放行真关闭；
 * - 托盘没建起来 → 不该，否则用户关不掉程序，只能去任务管理器杀；
 * - 其余情况 → 收进托盘，采集继续。
 */
export function shouldHideOnClose(context: CloseContext): boolean {
  return !context.quitting && context.trayAvailable
}
