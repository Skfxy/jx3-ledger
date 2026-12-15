/**
 * 用真机聊天库给 app 的账本库灌一份示例数据。
 *
 *   npm run seed:chatlog                       # 用默认的真机库 + app 真实账本库
 *   npm run seed:chatlog -- D:/x/chatlog.db    # 指定聊天库
 *   JX3_SEED_DB=D:/x/ledger.db npm run seed:chatlog
 *
 * 实现上不复制解析逻辑：直接跑 tests/chatlog-replay.test.ts，
 * 用 JX3_SEED_DB 把回放结果写进目标库，保证「示例数据」和「自动记账」走同一条代码。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const appData = process.env.APPDATA ?? join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming')
const seedDb = process.env.JX3_SEED_DB ?? join(appData, 'jx3-ledger', 'jx3-ledger.db')
const chatDb = process.argv[2] ?? process.env.JX3_CHAT_DB ?? 'C:/Users/xnyf/Desktop/测试数据/chatlog_beb1fc.v2(1).db'

mkdirSync(dirname(seedDb), { recursive: true })

console.log(`聊天库：${chatDb}`)
console.log(`写入库：${seedDb}`)

const result = spawnSync(
  'npx',
  ['vitest', 'run', 'tests/chatlog-replay.test.ts', '--reporter=verbose'],
  {
    cwd: resolve('.'),
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, JX3_SEED_DB: seedDb, JX3_CHAT_DB: chatDb }
  }
)

if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1)

/**
 * 示例数据补一条心法。
 *
 * 聊天记录里没有门派，补账只会写角色名和区服，`characters.school` 是空的——
 * 账本里那一格就退化成「?」圆点，看着像门派图标丢了。
 * 这里给示例库预填一次，但**不置 school_confirmed**：预填不是人确认过的，
 * 角色页照旧会问一遍，用户选了就以用户为准。
 */
const DEMO_XINFA = '北傲诀'

try {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const Database = require('better-sqlite3')
  const db = new Database(seedDb)
  const info = db
    .prepare('UPDATE characters SET school = ? WHERE school IS NULL OR school = ?')
    .run(DEMO_XINFA, '')
  db.close()
  console.log(`心法预填：${info.changes} 个角色 → ${DEMO_XINFA}`)
} catch (error) {
  console.warn('心法预填跳过：', error.message)
}

process.exit(0)