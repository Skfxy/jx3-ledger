/**
 * 拉取心法图标到 src/renderer/assets/xinfa/。
 *
 * 只在开发期跑一次（或魔盒图标更新后重跑），产物随仓库提交。
 * 运行时绝不联网：见 src/renderer/utils/xinfa-icons.ts 与 INV-2。
 *
 * 用法：node scripts/fetch-xinfa-icons.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'src', 'renderer', 'assets', 'xinfa')
const BASE = 'https://img.jx3box.com/image/xf'

/** 心法名 → 心法 ID（与 xinfa-icons.ts 的映射保持一致） */
const XINFA = {
  洗髓经: 10002,
  易筋经: 10003,
  紫霞功: 10014,
  太虚剑意: 10015,
  花间游: 10021,
  傲血战意: 10026,
  离经易道: 10028,
  铁牢律: 10062,
  云裳心经: 10080,
  冰心诀: 10081,
  问水诀: 10144,
  山居剑意: 10145,
  毒经: 10175,
  补天诀: 10176,
  惊羽诀: 10224,
  天罗诡道: 10225,
  焚影圣诀: 10242,
  明尊琉璃体: 10243,
  笑尘诀: 10268,
  铁骨衣: 10389,
  分山劲: 10390,
  莫问: 10447,
  相知: 10448,
  北傲诀: 10464,
  凌海诀: 10533,
  隐龙诀: 10585,
  太玄经: 10615,
  灵素: 10626,
  无方: 10627,
  孤锋诀: 10698,
  山海心诀: 10756,
  周天功: 10786,
  幽罗引: 10821
}

mkdirSync(OUT_DIR, { recursive: true })

let ok = 0
const failed = []

for (const [name, id] of Object.entries(XINFA)) {
  const response = await fetch(`${BASE}/${id}.png`)
  if (!response.ok) {
    failed.push(`${name}(${id}) ${response.status}`)
    continue
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  writeFileSync(join(OUT_DIR, `${id}.png`), buffer)
  ok += 1
}

console.log(`下载完成：${ok} 个`)
if (failed.length > 0) {
  console.error(`失败 ${failed.length} 个：${failed.join('、')}`)
  process.exitCode = 1
}
