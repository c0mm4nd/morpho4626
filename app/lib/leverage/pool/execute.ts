import { onlineManager } from '@tanstack/react-query'
import { isHash, type Hex } from 'viem'
import { quoteLifetime } from '../../tx/guarded'
import { healthAccepted } from '../../tx/health'
import type { TxStep } from '../../tx/useTxFlow'
import { atomicRequest, type Provider } from '../capabilities'
import { checkRefresh, guardedExecution, type Execution } from '../execution'
import type { PoolPlan } from './route'

export type PoolExecution = Execution<PoolPlan> & { protocol: 'pool'; provider: () => Promise<Provider> }

export async function waitBatch(provider: Provider, result: unknown, report: (hash: Hex) => void) {
  const id = (result as { id?: string })?.id
  if (!id || typeof id !== 'string') throw Error('Wallet returned no batch ID. Check wallet activity before retrying.')
  for (let n = 0; n < 180; n++) {
    const status = await provider.request({ method: 'wallet_getCallsStatus', params: [id] }) as {
      id: string; receipts?: { transactionHash: Hex }[]; status: number; atomic: boolean; chainId: string
    }
    if (status?.id !== id || status.chainId !== '0x1' || !Number.isInteger(status.status)) throw Error('Unexpected batch status.')
    if (status.status >= 100 && status.status < 200) {
      await new Promise(resolve => setTimeout(resolve, 2000))
      continue
    }
    const hash = status.receipts?.[0]?.transactionHash
    if (hash && isHash(hash)) report(hash)
    if (!hash || !isHash(hash) || status.receipts?.length !== 1 || status.atomic !== true || status.status !== 200) {
      throw Error(`Atomic batch failed or unverified (${status.status}). Check wallet activity${hash ? ' · ' + hash : ''}.`)
    }
    return hash
  }
  throw Error(`Batch ${id} still pending. Check wallet activity before retrying.`)
}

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
  return [{ kind: 'atomic', label: 'Confirm atomic Pool batch', verify, send: async (checkWallet, report) => {
    const start = Date.now()
    const provider = await execution.provider()
    const request = await atomicRequest(provider, plan)
    const fresh = await rebuild(plan)
    checkRefresh(plan, fresh)
    if (!fresh.funded || !healthAccepted(fresh.worst.health, accepted) || !onlineManager.isOnline() ||
        Date.now() - start > quoteLifetime || BigInt(Date.now()) >= plan.quote.deadline * 1000n) {
      throw Error('Refresh the preview and confirm the latest position.')
    }
    checkWallet()
    const result = await provider.request({ method: request.method, params: [...request.params] })
    return waitBatch(provider, result, report)
  } }]
}
