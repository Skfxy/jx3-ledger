import { registerAppIpc } from './app'
import { registerConfigIpc } from './config'
import { registerDiagnosticsIpc } from './diagnostics'
import { registerLedgerIpc } from './ledger'
import { registerLogIpc } from './log'
import { registerPresenceIpc } from './presence'
import { registerReportIpc } from './report'
import { registerWindowIpc } from './window'

/**
 * IPC 注册总入口。
 *
 * 新增领域（角色 / 账本 / 设置 / 采集）时，在这里加一行即可，
 * 不要在 main/index.ts 里散落注册。
 */
export function registerIpc(): void {
  registerAppIpc()
  registerConfigIpc()
  registerDiagnosticsIpc()
  registerLedgerIpc()
  registerLogIpc()
  registerPresenceIpc()
  registerReportIpc()
  registerWindowIpc()
}
