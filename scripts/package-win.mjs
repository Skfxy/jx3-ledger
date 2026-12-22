/**
 * Windows 打包收尾：因为本机没有创建符号链接的特权，electron-builder 解不开
 * winCodeSign 缓存（里面含 macOS dylib 符号链接），无法自行往 exe 里写图标与版本信息。
 *
 * 所以流程改成：
 *   1. electron-builder --win --dir      只出 unpacked 目录
 *   2. rcedit 写入图标与版本信息（npm 包自带二进制，不依赖 winCodeSign 缓存）
 *   3. electron-builder --win nsis --prepackaged  用改好的目录封安装包
 *
 * 用法：npm run build:win
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import rceditModule from 'rcedit'

// rcedit 4.x 的 CommonJS 导出是函数本身；个别版本挂在 .rcedit 上，两种都兼容
const rcedit = typeof rceditModule === 'function' ? rceditModule : rceditModule.rcedit

const root = resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf-8'))

function run(command, args) {
  console.log(`\n> ${command} ${args.join(' ')}`)
  execFileSync(command, args, { cwd: root, stdio: 'inherit', shell: true })
}

run('npx', ['electron-builder', '--win', '--dir'])

const exeName = '话游-剑三本地账册.exe'
const exePath = resolve(root, 'release/win-unpacked', exeName)
console.log(`\n> rcedit ${exePath}`)
await rcedit(exePath, {
  icon: resolve(root, 'build/icon.ico'),
  'version-string': {
    CompanyName: 'xnyf',
    FileDescription: '话游-剑三本地账册',
    ProductName: '话游-剑三本地账册',
    LegalCopyright: 'Copyright © 2026 xnyf',
    OriginalFilename: exeName
  },
  'file-version': pkg.version,
  'product-version': pkg.version
})

run('npx', [
  'electron-builder',
  '--win',
  'nsis',
  '--prepackaged',
  resolve(root, 'release/win-unpacked')
])

console.log('\n打包完成：release/ 下可找到安装包')
