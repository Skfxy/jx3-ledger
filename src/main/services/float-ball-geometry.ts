/**
 * 悬浮球的位置换算（E05-S3）。
 *
 * 单独放一个不依赖 electron 的文件：`screen.getDisplayNearestPoint` 这些 API
 * 在单测里根本调不了，而"拔掉副屏后球跑没跑丢"恰恰是最容易出错、又最难手工复现的一步。
 * 所以这里只接普通的矩形数据，调用方负责把 Electron 的 display 折成这个形状。
 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** 球盖住的那个点：左上角 + 半个球身，判"在哪块屏"比用左上角准 */
function centerOf(position: Point, size: number): Point {
  return { x: position.x + size / 2, y: position.y + size / 2 }
}

function contains(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  )
}

/**
 * 把位置钳到某块屏的可见区域内。
 *
 * 边界要用 `- size`：`x + width` 是右边缘，球再往右就有一半伸出屏幕外了。
 */
export function clampToRect(position: Point, size: number, area: Rect): Point {
  const maxX = area.x + area.width - size
  const maxY = area.y + area.height - size
  return {
    x: Math.min(Math.max(position.x, area.x), Math.max(area.x, maxX)),
    y: Math.min(Math.max(position.y, area.y), Math.max(area.y, maxY))
  }
}

/**
 * 给一个位置挑屏幕并钳住。
 *
 * - 位置落在某块屏里 → 用它
 * - 不在任何屏里（副屏被拔掉、分辨率变了）→ 用主屏，并钳回可见区域
 *
 * `areas[0]` 约定为主屏工作区（调用方按 `screen.getPrimaryDisplay().workArea` 放第一个）。
 */
export function clampToVisible(position: Point, size: number, areas: Rect[]): Point {
  if (areas.length === 0) return position
  const center = centerOf(position, size)
  const host = areas.find((area) => contains(area, center)) ?? areas[0]
  return clampToRect(position, size, host)
}

/** 默认位置：主屏右下角，离边 24px */
export function defaultPosition(size: number, area: Rect, margin = 24): Point {
  return clampToRect(
    { x: area.x + area.width - size - margin, y: area.y + area.height - size - margin },
    size,
    area
  )
}
