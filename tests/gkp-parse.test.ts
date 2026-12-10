import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import iconv from 'iconv-lite'
import { KDATA_COMPRESS_FLAG, KDATA_HASH_FLAG, writeBinary, writeKData } from '@jx3box/jx3-luadata'
import { parseArchiveName, parseGkpBuffer, parseGkpFile } from '@main/services/gkp-parse'

/**
 * 解析层的样本全部由「已知结构 → 编码成三种容器」反向构造。
 * 因为手上没有真机字节，只能用库自己的写入端造出等价字节，
 * 保证「容器识别 + 解码 + 归一化」三段链路各自可证。
 */

const SAMPLE_LUA = `return {
  GKP_Map = '决战天策府',
  GKP_Time = 1791453817,
  GKP_Record = {
    { key = 'r1', szName = '玄晶', nQuality = 5, szNpcName = '李复', szPlayer = '素霏', nMoney = 3000, nTime = 1791454200, nUiId = 1001 },
    { key = 'r2', szPlayer = '一坨稀粑粑', nMoney = -500, nTime = 1791454300, nUiId = 0 },
    { key = 'r3', szName = '已删除', szPlayer = '某人', nMoney = 800, bDelete = true },
    { key = 'r4', szName = '', szPlayer = '买家丙', nMoney = '3000', szNpcName = '', nTime = '' }
  },
  GKP_Account = {
    { key = 'a1', szPlayer = '素霏', nGold = 1200, nTime = 1791454400, dwMapID = 1001 },
    { key = 'a2', szPlayer = '买家甲', nGold = -1000, nTime = 1791454500 },
    { key = 'a3', szPlayer = 'System', nGold = 5, nTime = 1791454600 },
    { key = 'a4', szPlayer = 'System', nGold = 50, nTime = 1791454700 },
    { key = 'a5', szPlayer = '玩家乙', nGold = 0, nTime = 1791454800 }
  }
}`

const SAMPLE_OBJECT = {
  GKP_Map: '决战天策府',
  GKP_Time: 1791453817,
  GKP_Record: [
    { key: 'r1', szName: '玄晶', nQuality: 5, szNpcName: '李复', szPlayer: '素霏', nMoney: 3000, nUiId: 1001 },
    { key: 'r2', szPlayer: '一坨稀粑粑', nMoney: -500, nUiId: 0 }
  ],
  GKP_Account: [
    { key: 'a1', szPlayer: '素霏', nGold: 1200 },
    { key: 'a2', szPlayer: '买家甲', nGold: -1000 }
  ]
}

const ARCHIVE_NAME = '2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat'

function gbk(text: string): Buffer {
  return iconv.encode(text, 'gbk')
}

function standalone(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

function textSample(): Buffer {
  return gbk(SAMPLE_LUA)
}

function binarySample(): Buffer {
  return Buffer.from(writeBinary(SAMPLE_OBJECT, { encoding: 'gbk' }))
}

function kdataSample(payload: ArrayBuffer): Buffer {
  return Buffer.from(
    writeKData(payload, { compress: KDATA_COMPRESS_FLAG.Lzf, hash: KDATA_HASH_FLAG.Crc32 })
  )
}

describe('parseArchiveName', () => {
  it('带序号 / 不带序号 / 仅日期三种都能读', () => {
    const seq = parseArchiveName('2026-12-07-20-43-37-1_25人英雄洛阳之战.gkp.jx3dat')
    expect(seq.dungeonName).toBe('25人英雄洛阳之战')
    expect(seq.sequence).toBe(1)
    expect(new Date(seq.startedAt ?? '').getHours()).toBe(20)

    const noSeq = parseArchiveName('2026-12-07-20-43-37_25人英雄洛阳之战.gkp.jx3dat')
    expect(noSeq.startedAt).toBe(seq.startedAt)
    expect(noSeq.sequence).toBeUndefined()

    const dateOnly = parseArchiveName('2026-12-07.gkp.jx3dat')
    expect(dateOnly.dungeonName).toBeUndefined()
    expect(dateOnly.dateOnly).toBe(true)
    expect(new Date(dateOnly.startedAt ?? '').getHours()).toBe(0)
  })

  it('非法时间不猜，返回 undefined', () => {
    const bogus = parseArchiveName('2026-13-45-99-99-99_某副本.gkp.jx3dat')
    expect(bogus.startedAt).toBeUndefined()
    expect(bogus.dungeonName).toBe('某副本')

    const feb30 = parseArchiveName('2026-02-30.gkp.jx3dat')
    expect(feb30.startedAt).toBeUndefined()
  })

  it('不是归档命名的文件返回空结果', () => {
    expect(parseArchiveName('current.gkp.jx3dat').startedAt).toBeUndefined()
    expect(parseArchiveName('随便一个文件.jx3dat').dungeonName).toBeUndefined()
  })
})

describe('parseGkpBuffer · 文本容器', () => {
  it('四段落位与 §8.2 映射表一致', () => {
    const result = parseGkpBuffer(textSample(), ARCHIVE_NAME, { character: '素霏' })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const archive = result.archive
    expect(archive.container).toBe('text')
    expect(archive.gkpMap).toBe('决战天策府')
    expect(archive.gkpTime).toBe(1791453817)
    // 文件名优先
    expect(archive.dungeonName).toBe('25人英雄洛阳之战')
    expect(new Date(archive.startedAt ?? '').getHours()).toBe(20)

    expect(archive.loot).toHaveLength(3)
    const first = archive.loot[0]
    expect(first).toMatchObject({
      recordKey: 'r1',
      itemName: '玄晶',
      quality: 5,
      sourceNpc: '李复',
      buyer: '素霏',
      price: 3000,
      category: 'loot',
      nUiId: 1001
    })
  })

  it('负价转补贴、字符串价转数字、空字段静默降级', () => {
    const result = parseGkpBuffer(textSample(), ARCHIVE_NAME)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const subsidy = result.archive.loot.find((item) => item.recordKey === 'r2')
    expect(subsidy?.category).toBe('subsidy')
    expect(subsidy?.price).toBe(500)

    const stringPrice = result.archive.loot.find((item) => item.recordKey === 'r4')
    expect(stringPrice?.price).toBe(3000)
    expect(stringPrice?.itemName).toBeUndefined()
    expect(stringPrice?.sourceNpc).toBeUndefined()
    expect(stringPrice?.occurredAt).toBeUndefined()
  })

  it('三条过滤规则都生效', () => {
    const result = parseGkpBuffer(textSample(), ARCHIVE_NAME)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    // bDelete
    expect(result.archive.loot.some((item) => item.recordKey === 'r3')).toBe(false)
    expect(result.archive.rawRecordCount).toBe(4)
    // |nGold| < 1 与 System 默认关
    expect(result.archive.accounts.map((item) => item.recordKey)).toEqual(['a1', 'a2'])
    // System 开着时 <10 金仍然忽略
    const withSystem = parseGkpBuffer(textSample(), ARCHIVE_NAME, { includeSystem: true })
    expect(withSystem.ok).toBe(true)
    if (!withSystem.ok) return
    const systemRows = withSystem.archive.accounts.filter((item) => item.kind === 'system')
    expect(systemRows).toHaveLength(1)
    expect(systemRows[0].amount).toBe(50)
  })

  it('nGold 正负转 direction + 非负 amount', () => {
    const result = parseGkpBuffer(textSample(), ARCHIVE_NAME, { character: '素霏' })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const income = result.archive.accounts.find((item) => item.recordKey === 'a1')
    expect(income).toMatchObject({
      characterName: '素霏',
      counterparty: '素霏',
      direction: 'income',
      amount: 1200,
      kind: 'trade',
      mapId: 1001
    })
    const expense = result.archive.accounts.find((item) => item.recordKey === 'a2')
    expect(expense).toMatchObject({ direction: 'expense', amount: 1000 })
  })

  it('参与人数去重，排除 System', () => {
    const result = parseGkpBuffer(textSample(), ARCHIVE_NAME)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.archive.participants).toEqual(
      expect.arrayContaining(['素霏', '一坨稀粑粑', '买家丙', '买家甲'])
    )
    // 被过滤掉的记录（|nGold| < 1）不参与人数推断
    expect(result.archive.participants).not.toContain('玩家乙')
    expect(result.archive.participants).not.toContain('System')
  })

  it('没有 return 前缀也能解析', () => {
    const noReturn = SAMPLE_LUA.replace(/^return\s*/, ' ')
    const result = parseGkpBuffer(gbk(noReturn), ARCHIVE_NAME)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.archive.gkpMap).toBe('决战天策府')
  })

  it('文件名只有日期时，dungeonName 回落到 GKP_Map', () => {
    const result = parseGkpBuffer(textSample(), '2026-12-07.gkp.jx3dat')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.archive.dungeonName).toBe('决战天策府')
    expect(result.archive.warnings.some((item) => item.field === 'fileName')).toBe(true)
  })
})

describe('parseGkpBuffer · 二进制容器', () => {
  it('binary 容器直接给出结构', () => {
    const result = parseGkpBuffer(binarySample(), ARCHIVE_NAME)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.archive.container).toBe('binary')
    expect(result.archive.gkpMap).toBe('决战天策府')
    expect(result.archive.loot.map((item) => item.recordKey)).toEqual(['r1', 'r2'])
    expect(result.archive.accounts).toHaveLength(2)
  })

  it('kdata 容器解压后还原文本', () => {
    const result = parseGkpBuffer(kdataSample(standalone(textSample())), ARCHIVE_NAME)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.archive.container).toBe('kdata')
    expect(result.archive.loot).toHaveLength(3)
  })

  it('kdata 里再套 binary 也能解', () => {
    const inner = writeBinary(SAMPLE_OBJECT, { encoding: 'gbk' })
    const result = parseGkpBuffer(kdataSample(inner), ARCHIVE_NAME)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.archive.container).toBe('kdata')
    expect(result.archive.gkpMap).toBe('决战天策府')
  })
})

describe('parseGkpBuffer · 容错', () => {
  it('空文件返回 empty', () => {
    const result = parseGkpBuffer(Buffer.alloc(0), ARCHIVE_NAME)
    expect(result).toMatchObject({ ok: false, reason: 'empty' })
  })

  it('非法 GBK 字节不抛，保留可读部分并记 warning', () => {
    const bad = Buffer.concat([gbk('return { GKP_Map = "'), Buffer.from([0x81, 0x30]), gbk('", GKP_Time = 1791453817 }')])
    const result = parseGkpBuffer(bad, ARCHIVE_NAME)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.archive.warnings.some((item) => item.field === 'text')).toBe(true)
    expect(result.archive.gkpTime).toBe(1791453817)
  })

  it('随机字节不抛，返回 parse_error', () => {
    const noise = Buffer.alloc(200)
    for (let index = 0; index < noise.length; index += 1) noise[index] = (index * 37) % 256
    const result = parseGkpBuffer(noise, ARCHIVE_NAME)
    expect(result.ok).toBe(false)
  })

  it('不是金团表的 Lua 判 not-gkp', () => {
    const result = parseGkpBuffer(gbk('return { hello = "world" }'), ARCHIVE_NAME)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('not-gkp')
  })

  it('parseGkpFile 读不到文件时返回 read 原因', () => {
    const result = parseGkpFile(join(tmpdir(), '不存在的文件-xyz.jx3dat'))
    expect(result).toMatchObject({ ok: false, reason: 'read' })
  })

  it('parseGkpFile 能读真实落盘文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'jx3-parse-'))
    try {
      const file = join(root, ARCHIVE_NAME)
      writeFileSync(file, textSample())
      const result = parseGkpFile(file, { character: '素霏' })
      expect(result.ok).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

afterAll(() => {
  // 临时目录在各用例内自行清理；这里只留钩子，防止将来加重资源没处收
})

describe('parseGkpBuffer · 加密容器', () => {
  it('高熵字节判成 encrypted，并给出可操作提示', () => {
    // 真机样本的熵是 7.99 bit/byte、256 种字节值全出现，用真随机近似它
    const noise = Buffer.from(
      Array.from({ length: 4096 }, (_, index) => (index * 197 + 91) % 256)
    )
    const result = parseGkpBuffer(noise, ARCHIVE_NAME)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('encrypted')
    expect(result.message).toContain('数据保存模式')
  })

  it('明文 Lua 不会被误判成加密', () => {
    const result = parseGkpBuffer(textSample(), ARCHIVE_NAME, { character: '素霏' })
    expect(result.ok).toBe(true)
  })
})
