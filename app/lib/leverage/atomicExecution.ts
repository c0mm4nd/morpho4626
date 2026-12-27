import { onlineManager } from '@tanstack/react-query'
import { sendBatch } from '../tx/atomic'
import { quoteLifetime } from '../tx/guarded'
import { healthAccepted } from '../tx/health'
import type { TxStep } from '../tx/useTxFlow'
import { atomicRequest, type Provider } from './capabilities'
import { checkRefresh, type Execution, type LeveragePlan } from './execution'

export type BatchWallet = { walletId?: string; provider: () => Promise<Provider> }

export function atomicExecution<P extends Extract<LeveragePlan, { atomicRequired: true }>>(
  execution: Execution<P> & BatchWallet, accepted?: bigint,
): TxStep[] {
  const { plan, rebuild, verify } = execution
  if (!healthAccepted(plan.worst.health, accepted)) return []
  return [{ kind: 'atomic', label: plan.protocol === 'fluid' ? 'Confirm atomic Fluid batch' : 'Confirm atomic Pool batch', permissions: plan.permissions, verify, send: async (checkWallet, report) => {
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
