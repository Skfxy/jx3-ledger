#!/usr/bin/env node
/**
 * 造性能数据的开发脚本（E03-S3）。
 *
 * 测试里的 5 万场次是内存临时库，看不到界面；要在真机上肉眼看「5 万场次时
 * 首屏卡不卡」，就需要往一个真实的库里灌数据：
 *
 *   node scripts/seed-perf-data.mjs --db "%APPDATA%\jx3-ledger\jx3-ledger.db" --count 50000
 *
 * 参数：
 *   --db     目标库路径（必填，自己指定的库；不传就报错，避免误写正式账本）
 *   --count  场次数量，默认 50000
 *   --chars  角色数量，默认 8
 *
 * 只写 raids / characters，不写明细；口径按真实分布混 15% 的 5 人本与被排除场次。
 * 加 --reset 会先清空 raids 与 characters（只在这个库是测试库时才用）。
 */

import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const args = process.argv.slice(2)

function argOf(name, fallback) {
  const index = args.indexOf(`--${name}`)
  if (index === -1) return fallback
  return args[index + 1] ?? fallback
}

const dbPath = argOf('db')
if (!dbPath) {
  console.error('用法：node scripts/seed-perf-data.mjs --db <库路径> [--count 50000] [--chars 8] [--reset]')
  process.exit(1)
}

const count = Number(argOf('count', '50000'))
const charCount = Number(argOf('chars', '8'))
const reset = args.includes('--reset')
const target = resolve(dbPath)

mkdirSync(dirname(target), { recursive: true })
const db = new Database(target)
db.pragma('journal_mode = WAL')

const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('characters', 'raids')")
  .all()
if (tables.length < 2) {
  console.error(`${target} 不像账本库（缺 characters / raids），先让应用跑一次迁移`)
  process.exit(1)
}

const DUNGEONS = [
  '25人普通洛阳之战',
  '25人英雄洛阳之战',
  '10人普通无量宫',
  '25人普通武狱黑牢',
  '5人英雄梵空禅院'
]

let state = 20261211
const rand = () => {
  state = (state * 1664525 + 1013904223) >>> 0
  return state / 0x100000000
}

const pad = (n) => String(n).padStart(2, '0')
const startedAtOf = () => {
  const year = 2025 + Math.floor(rand() * 2)
  const month = 1 + Math.floor(rand() * 12)
  const day = 1 + Math.floor(rand() * 28)
  const hour = Math.floor(rand() * 24)
  const minute = Math.floor(rand() * 60)
  const bare = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00`
  return rand() < 0.7 ? `${bare}+08:00` : `${bare}.000Z`
}

const insertCharacter = db.prepare(
  `INSERT INTO characters (name, server, school, school_confirmed, role_dir, created_at, updated_at)
   VALUES (?, '梦江南', ?, 1, ?, '2026-01-01T00:00:00+08:00', '2026-01-01T00:00:00+08:00')`
)
const insertRaid = db.prepare(
  `INSERT INTO raids (
     character_id, dungeon_name, difficulty, started_at,
     include_in_stats, status, source, income_total, expense_total, net_total
   ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
)

const SCHOOLS = ['霸刀', '天策', '七秀', '万花', '纯阳', '少林', '五毒', '长歌']

const run = db.transaction(() => {
  if (reset) {
    db.prepare('DELETE FROM raids').run()
    db.prepare('DELETE FROM characters').run()
  }

  const ids = []
  for (let i = 0; i < charCount; i += 1) {
    const name = `压测角色${i + 1}`
    const existed = db.prepare('SELECT id FROM characters WHERE name = ? AND server = ?').get(name, '梦江南')
    ids.push(
      existed
        ? existed.id
        : Number(insertCharacter.run(name, SCHOOLS[i % SCHOOLS.length], `${name}-dir`).lastInsertRowid)
    )
  }

  for (let i = 0; i < count; i += 1) {
    const excluded = rand() < 0.15
    const income = Math.round(rand() * 50000)
    const expense = Math.round(rand() * 12000)
    insertRaid.run(
      ids[Math.floor(rand() * ids.length)],
      DUNGEONS[Math.floor(rand() * DUNGEONS.length)],
      startedAtOf(),
      excluded ? 0 : 1,
      excluded ? 'excluded' : rand() < 0.5 ? 'confirmed' : 'draft',
      rand() < 0.8 ? 'auto' : 'manual',
      income,
      expense,
      income - expense
    )
  }
})

const startedAt = performance.now()
run()
db.pragma('wal_checkpoint(TRUNCATE)')

const total = db.prepare('SELECT COUNT(*) AS c FROM raids').get().c
console.log(
  `${target} 现有 ${total} 场；本次写入 ${count} 场用时 ${(performance.now() - startedAt).toFixed(0)}ms`
)
db.close()
