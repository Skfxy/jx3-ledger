/**
 * 人工记一笔的时间合成（E02-S5）。
 *
 * 表单只让用户选日期、时间可不填。留空就按当天 00:00 落库，
 * 不拿「保存时刻」冒充开打时间——账本里宁可看得出这是补录。
 */

/** `2026-12-09` + `21:47` → ISO；时间留空按 `00:00`；日期不合法返回 null */
export function composeManualStartedAt(date: string, time: string): string | null {
  const day = date.trim()
  if (!day) return null
  const clock = time.trim() || '00:00'
  // 不带时区后缀的 ISO 由 Date 按本地时区解析，正是我们要的「玩家本地那一天」
  const parsed = new Date(`${day}T${clock}:00`)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString()
}
