/**
 * 拉取门派矢量图标到 src/renderer/assets/school/。
 *
 * 来源：剑网3魔盒矢量库 https://www.jx3box.com/app/design/vector
 * 直链格式：https://cdn.jx3box.com/design/vector/school/<门派ID>.svg
 *
 * 只在开发期跑一次（或魔盒图标更新后重跑），产物随仓库提交。
 * 运行时绝不联网：悬浮球通过本地资源渲染白色图标（INV-2）。
 *
 * 用法：node scripts/fetch-school-icons.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'src', 'renderer', 'assets', 'school')
const BASE = 'https://cdn.jx3box.com/design/vector/school'

/** 项目内门派名 → 魔盒矢量库门派 ID（与 school-icons.ts 的映射保持一致） */
const SCHOOLS = {
  天策: 1,
  万花: 2,
  纯阳: 3,
  七秀: 4,
  少林: 5,
  藏剑: 6,
  丐帮: 7,
  明教: 8,
  五毒: 9,
  唐门: 10,
  苍云: 18,
  长歌: 19,
  霸刀: 20,
  蓬莱: 21,
  凌雪阁: 22,
  衍天宗: 23,
  药宗: 24,
  刀宗: 26,
  万灵山庄: 29,
  段氏: 38,
  无相楼: 39
}

mkdirSync(OUT_DIR, { recursive: true })

let ok = 0
const failed = []

for (const [name, id] of Object.entries(SCHOOLS)) {
  const response = await fetch(`${BASE}/${id}.svg`)
  if (!response.ok) {
    failed.push(`${name}(${id}) ${response.status}`)
    continue
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  writeFileSync(join(OUT_DIR, `${id}.svg`), buffer)
  ok += 1
}

console.log(`下载完成：${ok} 个`)
if (failed.length > 0) {
  console.error(`失败 ${failed.length} 个：${failed.join('、')}`)
  process.exitCode = 1
}