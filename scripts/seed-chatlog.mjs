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

process.exit(result.status ?? 1)