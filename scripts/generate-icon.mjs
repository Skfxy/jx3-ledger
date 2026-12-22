/**
 * 从设计母版生成应用图标：《话游-剑三本地账册》。
 *
 * 母版 build/icon-source.png 是 1536×1536、白底亮圆角方图（原版净图）。
 * 这里不引 sharp / png-to-ico 之类的二进制依赖，纯 Node 内置 zlib 完成：
 *   1. 解 PNG（8-bit RGB / RGBA，非隔行）
 *   2. 用圆角矩形蒙版把四角白底裁成透明（蒙版比母版原白边略收一点，避免留白边）
 *   3. 按整数倍面积平均缩到各目标尺寸（全程预乘 alpha，边缘不出黑/白边）
 *   4. 写 build/icon.ico（256→16 多帧 PNG ICO）、build/icon.png（512）、
 *      resources/tray.png（32）、src/renderer/assets/app-icon.png（128）
 *
 * 用法：npm run icon（即 node scripts/generate-icon.mjs）
 */
import { deflateSync, inflateSync } from 'node:zlib'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const SOURCE = resolve('build/icon-source.png')

/** 母版宽 1536 时的圆角半径：母版白边圆角约 277，向内收一点把抗锯齿白边裁干净 */
const MASTER_SIZE = 1536
const CORNER_RADIUS = 285

const ICO_SIZES = [256, 128, 64, 48, 32, 24, 16]
const PNG_SIZE = 512
const TRAY_SIZE = 32
const APP_ICON_SIZE = 128

/** 读 8-bit RGB / RGBA、非隔行 PNG，返回 { width, height, bpp, pixels } */
function readPng(path) {
  const buf = readFileSync(path)
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error(`不是 PNG：${path}`)

  let pos = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []

  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    }
    pos += 12 + length
  }

  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`母版格式不支持：bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`)
  }

  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const raw = inflateSync(Buffer.concat(idat))
  const pixels = Buffer.alloc(width * height * bpp)
  let prev = Buffer.alloc(stride)

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const row = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
    const cur = pixels.subarray(y * stride, (y + 1) * stride)
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0
      const b = prev[i]
      const c = i >= bpp ? prev[i - bpp] : 0
      let value = row[i]
      if (filter === 1) value += a
      else if (filter === 2) value += b
      else if (filter === 3) value += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      } else if (filter !== 0) {
        throw new Error(`不支持的 PNG 过滤器：${filter}`)
      }
      cur[i] = value & 0xff
    }
    prev = cur
  }

  return { width, height, bpp, pixels }
}

/** 给母版四角裁圆角，输出 RGBA（其余区域不透明） */
function maskRoundedCorners({ width, height, bpp, pixels }) {
  const out = new Uint8Array(width * height * 4)
  const r = CORNER_RADIUS * (width / MASTER_SIZE)
  const halfW = width / 2
  const halfH = height / 2

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * bpp
      const di = (y * width + x) * 4
      // 圆角矩形有向距离场：内部为负
      const qx = Math.abs(x + 0.5 - halfW) - (halfW - r)
      const qy = Math.abs(y + 0.5 - halfH) - (halfH - r)
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
      const sd = outside + Math.min(Math.max(qx, qy), 0) - r
      const coverage = Math.min(1, Math.max(0, 0.5 - sd))
      const srcAlpha = bpp === 4 ? pixels[si + 3] / 255 : 1

      out[di] = pixels[si]
      out[di + 1] = pixels[si + 1]
      out[di + 2] = pixels[si + 2]
      out[di + 3] = Math.round(coverage * srcAlpha * 255)
    }
  }
  return out
}

/** 整数倍面积平均降采样（预乘 alpha，避免透明边缘串色） */
function resizeArea(src, srcSize, size) {
  if (!Number.isInteger(srcSize / size)) throw new Error(`只支持整数倍缩放：${srcSize} -> ${size}`)
  const k = srcSize / size
  const out = new Uint8Array(size * size * 4)
  const n = k * k

  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < k; sy++) {
        let idx = ((ty * k + sy) * srcSize + tx * k) * 4
        for (let sx = 0; sx < k; sx++, idx += 4) {
          const alpha = src[idx + 3] / 255
          r += src[idx] * alpha
          g += src[idx + 1] * alpha
          b += src[idx + 2] * alpha
          a += alpha
        }
      }
      const o = (ty * size + tx) * 4
      if (a > 0) {
        out[o] = Math.round(r / a)
        out[o + 1] = Math.round(g / a)
        out[o + 2] = Math.round(b / a)
        out[o + 3] = Math.round((a / n) * 255)
      }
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

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr.writeUInt8(8, 8) // 位深
  ihdr.writeUInt8(6, 9) // RGBA
  ihdr.writeUInt8(0, 10)
  ihdr.writeUInt8(0, 11)
  ihdr.writeUInt8(0, 12)

  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0 // filter = None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** 把多张 PNG 打包成多帧 ICO（Vista+ 支持全部用 PNG 帧） */
function wrapIco(frames) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(frames.length, 4)

  const entries = []
  let offset = header.length + frames.length * 16
  for (const frame of frames) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 0)
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 1)
    entry.writeUInt8(0, 2)
    entry.writeUInt8(0, 3)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(frame.png.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    offset += frame.png.length
  }

  return Buffer.concat([header, ...entries, ...frames.map((frame) => frame.png)])
}

function writeOut(file, data, label) {
  const target = resolve(file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data)
  console.log(`✓ ${label} → ${file}（${data.length} 字节）`)
}

// ===== 生成 =====
const master = maskRoundedCorners(readPng(SOURCE))

const frames = ICO_SIZES.map((size) => ({
  size,
  png: encodePng(resizeArea(master, MASTER_SIZE, size), size)
}))
writeOut('build/icon.ico', wrapIco(frames), `icon.ico（${ICO_SIZES.join('/')} 多帧）`)
writeOut('build/icon.png', encodePng(resizeArea(master, MASTER_SIZE, PNG_SIZE), PNG_SIZE), 'icon.png')
writeOut('resources/tray.png', encodePng(resizeArea(master, MASTER_SIZE, TRAY_SIZE), TRAY_SIZE), 'tray.png')
writeOut(
  'src/renderer/assets/app-icon.png',
  encodePng(resizeArea(master, MASTER_SIZE, APP_ICON_SIZE), APP_ICON_SIZE),
  'app-icon.png'
)