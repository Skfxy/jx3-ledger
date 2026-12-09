/**
 * 生成占位应用图标：build/icon.ico（256×256，单帧 PNG 嵌入 ICO 容器）。
 *
 * 为什么不引 sharp / png-to-ico：只为转一次格式加一个二进制依赖不划算。
 * Windows Vista 以后 ICO 允许直接存 PNG 帧，因此可以用 zlib 手写 PNG 再包一层目录。
 *
 * 用法：node scripts/generate-icon.mjs
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const SIZE = 256
const SS = 4 // 超采样倍数，用来把硬边缘磨平
const W = SIZE * SS

const COLORS = {
  bgTop: [30, 42, 56],
  bgBottom: [20, 30, 40],
  border: [62, 82, 104],
  spine: [230, 180, 80],
  row: [226, 196, 124],
  rowHi: [244, 218, 156]
}

const ROWS = [0.29, 0.4, 0.5, 0.6, 0.71]

function makeCanvas(size) {
  return new Uint8ClampedArray(size * size * 4)
}

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false
  const cx = Math.min(Math.max(x, x0 + r), x1 - r)
  const cy = Math.min(Math.max(y, y0 + r), y1 - r)
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= r * r
}

function blend(canvas, size, x, y, [r, g, b], alpha = 1) {
  const i = (y * size + x) * 4
  canvas[i] = canvas[i] * (1 - alpha) + r * alpha
  canvas[i + 1] = canvas[i + 1] * (1 - alpha) + g * alpha
  canvas[i + 2] = canvas[i + 2] * (1 - alpha) + b * alpha
  canvas[i + 3] = Math.min(255, canvas[i + 3] + 255 * alpha)
}

function draw() {
  const canvas = makeCanvas(W)

  // 全部在归一化坐标里判定，按整数像素落色，避免小数下标丢失像素
  for (let y = 0; y < W; y++) {
    const ny = y / W
    // 顶部略亮的纵向渐变
    const base = COLORS.bgTop.map((c, i) => Math.round(c + (COLORS.bgBottom[i] - c) * ny))
    for (let x = 0; x < W; x++) {
      const nx = x / W

      // 圆角底板
      if (inRoundRect(nx, ny, 0.02, 0.02, 0.98, 0.98, 0.2)) {
        const onBorder = !inRoundRect(nx, ny, 0.045, 0.045, 0.955, 0.955, 0.175)
        blend(canvas, W, x, y, onBorder ? COLORS.border : base, 1)
      }

      // 书脊
      if (inRoundRect(nx, ny, 0.16, 0.18, 0.28, 0.82, 0.05)) {
        blend(canvas, W, x, y, COLORS.spine, 1)
      }

      // 账本横线：五条明细，首条为主标题稍亮稍粗
      for (let index = 0; index < ROWS.length; index++) {
        const ry = ROWS[index]
        const thickness = index === 0 ? 0.055 : 0.038
        const right = index === 0 ? 0.82 : index === ROWS.length - 1 ? 0.68 : 0.78
        if (inRoundRect(nx, ny, 0.34, ry, right + 0.02, ry + thickness, thickness / 2)) {
          blend(canvas, W, x, y, index === 0 ? COLORS.rowHi : COLORS.row, 1)
        }
      }
    }
  }

  return canvas
}

function downsample(canvas) {
  const out = makeCanvas(SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * W + (x * SS + sx)) * 4
          r += canvas[i]
          g += canvas[i + 1]
          b += canvas[i + 2]
          a += canvas[i + 3]
        }
      }
      const n = SS * SS
      const o = (y * SIZE + x) * 4
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
      out[o + 3] = a / n
    }
  }
  return out
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([length, typeBuf, data, crcBuf])
}

function encodePng(rgba, size = SIZE) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr.writeUInt8(8, 8) // 位深
  ihdr.writeUInt8(6, 9) // RGBA
  ihdr.writeUInt8(0, 10)
  ihdr.writeUInt8(0, 11)
  ihdr.writeUInt8(0, 12)

  // 每行前加一个 filter 字节（0 = None）
  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0
    Buffer.from(rgba.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/**
 * 从已成形的画布再做一次整数倍降采样。
 * 托盘图标只有 16～32 px，直接塞 256 px 会被系统缩放糊成一团。
 */
function resizeTo(canvas, from, to) {
  const out = makeCanvas(to)
  const scale = from / to
  const n = scale * scale
  for (let y = 0; y < to; y++) {
    for (let x = 0; x < to; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const i = ((y * scale + sy) * from + (x * scale + sx)) * 4
          r += canvas[i]
          g += canvas[i + 1]
          b += canvas[i + 2]
          a += canvas[i + 3]
        }
      }
      const o = (y * to + x) * 4
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
      out[o + 3] = a / n
    }
  }
  return out
}

function wrapIco(png) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type = icon
  header.writeUInt16LE(1, 4) // 帧数

  const entry = Buffer.alloc(16)
  entry.writeUInt8(0, 0) // 宽 0 表示 256
  entry.writeUInt8(0, 1) // 高 0 表示 256
  entry.writeUInt8(0, 2) // 调色板颜色数
  entry.writeUInt8(0, 3) // reserved
  entry.writeUInt16LE(1, 4) // planes
  entry.writeUInt16LE(32, 6) // 位深
  entry.writeUInt32LE(png.length, 8)
  entry.writeUInt32LE(header.length + entry.length, 12)

  return Buffer.concat([header, entry, png])
}

const canvas = downsample(draw())
const png = encodePng(canvas)
const ico = wrapIco(png)
const target = resolve('build/icon.ico')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, ico)
writeFileSync(resolve('build/icon.png'), png)

// 托盘图标：32×32，打包时经 extraResources 放到 resources/tray.png
const TRAY_SIZE = 32
const trayPng = encodePng(resizeTo(canvas, SIZE, TRAY_SIZE), TRAY_SIZE)
mkdirSync(resolve('resources'), { recursive: true })
writeFileSync(resolve('resources/tray.png'), trayPng)

console.log(
  `icon.ico 生成完成：${ico.length} 字节（PNG 帧 ${png.length} 字节）；` +
    `tray.png ${TRAY_SIZE}×${TRAY_SIZE}，${trayPng.length} 字节`
)
