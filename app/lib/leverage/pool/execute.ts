import type { TxStep } from '../../tx/useTxFlow'
import { atomicExecution, type BatchWallet } from '../atomicExecution'
import { guardedExecution, type Execution } from '../execution'
import type { PoolPlan } from './route'

export type PoolExecution = Execution<PoolPlan> & BatchWallet & { protocol: 'pool' }

export function poolExecution(execution: PoolExecution, accepted?: bigint): TxStep[] {
  const { plan, rebuild, verify } = execution
  if (!plan.atomicRequired) {
    if (plan.protocol !== 'aave' || plan.direction !== 'partial') throw Error('Unsupported flash route.')
    return guardedExecution({ plan, verify, rebuild: async base => {
      const fresh = await rebuild(base)
      if (fresh.atomicRequired) throw Error('Wallet mode changed.')
      return fresh
    } }, accepted)
  }
  return atomicExecution({ ...execution, plan, rebuild: async base => {
    const fresh = await rebuild(base)
    if (!fresh.atomicRequired) throw Error('Wallet mode changed.')
    return fresh
  } }, accepted)
}
