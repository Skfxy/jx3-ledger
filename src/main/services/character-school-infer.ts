import { closeSync, existsSync, openSync, readdirSync, readSync } from 'node:fs'
import { join } from 'node:path'
import iconv from 'iconv-lite'
import { xinfaById, xinfaCandidatesByForce } from '@shared/xinfa'

/**
 * 角色心法自动识别的两个纯函数来源（E02-S11）。
 *
 * 1. 茗伊角色统计库 `dungeon_stat.v3.db` 的 `force`：门派编号，单心法门派可直接定心法
 *    （霸刀 → 北傲诀），双心法门派只到门派（明教 → 焚影圣诀 / 明尊琉璃体），不猜。
 * 2. 茗伊战斗日志 `.jcl` 的实体行：带明确的心法 ID，双心法门派也能定。
 *    真机样本：`{536986238,"叶无念·梦江南",23,10464,22549,[8]="432345564259376294"}`
 *    （名字, force, 心法ID, 装备分, guid）。
 */

/** `.jcl` 只读头部这么多字节：角色自己那行在文件前 256KB 内（真机 ~22KB 处），而单文件最大 60MB */
export const JCL_HEAD_BYTES = 256 * 1024

/** 只靠 force 推心法：单心法门派给唯一答案；双心法门派/未知编号返回 null（不猜） */
export function inferXinfaFromForce(force: number): string | null {
  const candidates = xinfaCandidatesByForce(force)
  return candidates.length === 1 ? (candidates[0] ?? null) : null
}

/** 角色自己的战斗日志目录：`<dataDir>/<guid>@zhcn_hd/userdata/combat_logs` */
export function combatLogDir(dataDir: string, guid: string): string {
  return join(dataDir, `${guid}@zhcn_hd`, 'userdata', 'combat_logs')
}

/**
 * 从一段 `.jcl` 文本（GBK 已解码）里找 guid 的角色实体行，取出心法 ID 对应的心法名。
 * 实体行形如 `<a>\t<b>\t<c>\t<d>\t4\t{id,"名字·区服",force,心法ID,装备分,[8]="guid"}`。
 */
export function xinfaFromJclText(text: string, guid: string): string | null {
  const marker = `"${guid}"`
  for (const line of text.split('\n')) {
    if (!line.includes(marker) || !line.includes('\t4\t')) continue
    const matched = /\{\d+,"[^"]{0,60}",\d+,(\d+),\d+/.exec(line)
    if (!matched) continue
    const name = xinfaById(matched[1] ?? '')
    if (name) return name
  }
  return null
}

/** 只读文件头部 bytes 字节并按 GBK 解码；读不到返回 null */
function readHead(file: string, bytes: number): string | null {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return null
  }
  try {
    const buffer = Buffer.alloc(bytes)
    const read = readSync(fd, buffer, 0, bytes, 0)
    return iconv.decode(buffer.subarray(0, read), 'gbk')
  } catch {
    return null
  } finally {
    try {
      closeSync(fd)
    } catch {
      // 关不上也不影响结果
    }
  }
}

/** 读该角色最新的 `.jcl`（按文件名倒序，最多试 3 个）定心法；没有日志或读不出返回 null */
export function readXinfaFromCombatLog(dataDir: string, guid: string): string | null {
  const dir = combatLogDir(dataDir, guid)
  if (!existsSync(dir)) return null
  let files: string[]
  try {
    files = readdirSync(dir)
      .filter((name) => name.endsWith('.jcl'))
      .sort()
      .reverse()
  } catch {
    return null
  }
  for (const file of files.slice(0, 3)) {
    const head = readHead(join(dir, file), JCL_HEAD_BYTES)
    if (!head) continue
    const name = xinfaFromJclText(head, guid)
    if (name) return name
  }
  return null
}