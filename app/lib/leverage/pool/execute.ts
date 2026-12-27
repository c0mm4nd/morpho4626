import { onlineManager } from '@tanstack/react-query'
import { sendBatch } from '../../tx/atomic'
import { quoteLifetime } from '../../tx/guarded'
import { healthAccepted } from '../../tx/health'
import type { TxStep } from '../../tx/useTxFlow'
import { atomicRequest, type Provider } from '../capabilities'
import { checkRefresh, guardedExecution, type Execution } from '../execution'
import type { PoolPlan } from './route'

export type PoolExecution = Execution<PoolPlan> & { protocol: 'pool'; walletId?: string; provider: () => Promise<Provider> }

export function poolExecution(execution: PoolExecution, accepted?: bigint): TxStep[] {
  const { plan, rebuild, verify } = execution
  if (!healthAccepted(plan.worst.health, accepted)) return []
  if (!plan.atomicRequired) {
    if (plan.protocol !== 'aave' || plan.direction !== 'partial') throw Error('Unsupported flash route.')
    return guardedExecution({ plan, verify, rebuild: async base => {
      const fresh = await rebuild(base)
      if (fresh.atomicRequired) throw Error('Wallet mode changed.')
      return fresh
    } }, accepted)
  }
  return [{ kind: 'atomic', label: 'Confirm atomic Pool batch', permissions: plan.permissions, verify, send: async (checkWallet, report) => {
    const start = Date.now()
    const provider = await execution.provider()
    const request = await atomicRequest(provider, plan, execution.walletId)
    const fresh = await rebuild(plan)
    checkRefresh(plan, fresh)
    if (!fresh.funded || !healthAccepted(fresh.worst.health, accepted) || !onlineManager.isOnline() ||
        Date.now() - start > quoteLifetime || BigInt(Date.now()) >= plan.quote.deadline * 1000n) {
      throw Error('Refresh the preview and confirm the latest position.')
    }
    checkWallet()
    return sendBatch(provider, request, report, execution.walletId)
  } }]
}
