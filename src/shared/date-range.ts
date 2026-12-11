/**
 * 日期区间的共用判断。
 *
 * 统计页的日期控件、IPC 收到外部区间，两处都要挡「起止颠倒」——
 * 挡在最前比在 SQL 里得到一个空结果好：空结果会被误读成「这段时间没打本」。
 */

/** `from` 晚于 `to` 时返回 true；任一缺失或解析不出来都算没颠倒 */
export function isRangeReversed(from?: string | null, to?: string | null): boolean {
  if (!from || !to) return false
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (Number.isNaN(start) || Number.isNaN(end)) return false
  return start > end
}
