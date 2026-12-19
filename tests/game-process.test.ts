import { describe, expect, it } from 'vitest'
import { parseTasklistOutput, parseTasklistPids } from '@main/services/game-process'

/**
 * tasklist 输出的判定逻辑。
 *
 * 最容易错的两处：
 * - 匹配不到时 Windows 打的是 `INFO: No tasks are running...`，不能误判成"在跑"；
 * - `JX3Update.exe` / `JX3Client.exe` 之类名字相近的进程不能被算进来。
 * 正式服旗舰端实际进程名是 JX3ClientX64.exe，JX3.exe 作为旧名兼容保留。
 */

const RUNNING_CLIENT = [
  'Image Name                     PID Session Name        Session#    Mem Usage',
  '========================= ======== ================ =========== ============',
  'JX3ClientX64.exe              6360 Console                    1  1,234,567 K',
  ''
].join('\r\n')

const RUNNING = [
  'Image Name                     PID Session Name        Session#    Mem Usage',
  '========================= ======== ================ =========== ============',
  'JX3.exe                      20184 Console                    1  1,234,567 K',
  ''
].join('\r\n')

const NOT_RUNNING = 'INFO: No tasks are running which match the specified criteria.\r\n'
const EMPTY = ''

describe('parseTasklistOutput', () => {
  it('输出里有 JX3ClientX64.exe 判定为运行中', () => {
    expect(parseTasklistOutput(RUNNING_CLIENT)).toBe(true)
  })

  it('输出里有 JX3.exe 也判定为运行中', () => {
    expect(parseTasklistOutput(RUNNING)).toBe(true)
  })

  it('INFO: No tasks... 判定为未运行', () => {
    expect(parseTasklistOutput(NOT_RUNNING)).toBe(false)
  })

  it('空输出判定为未运行', () => {
    expect(parseTasklistOutput(EMPTY)).toBe(false)
  })

  it('名字相近的进程不算（JX3Update.exe / JX3Client.exe）', () => {
    expect(parseTasklistOutput('JX3Update.exe   101  Console  1  10,000 K')).toBe(false)
    expect(parseTasklistOutput('JX3Client.exe   102  Console  1  10,000 K')).toBe(false)
  })

  it('大小写不敏感', () => {
    expect(parseTasklistOutput('jx3.EXE    20184 Console  1  1,234,567 K')).toBe(true)
    expect(parseTasklistOutput('jx3clientx64.EXE    6360 Console  1  1,234,567 K')).toBe(true)
  })
})

describe('parseTasklistPids', () => {
  it('解析出 PID 并去重', () => {
    expect(parseTasklistPids(RUNNING_CLIENT)).toEqual([6360])
    expect(
      parseTasklistPids(
        'JX3ClientX64.exe  6360 Console  1  1,234,567 K\r\nJX3ClientX64.exe  6360 Console  1  1,234,567 K\r\n'
      )
    ).toEqual([6360])
  })
})