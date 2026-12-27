import { checkRisk, type LeveragePlan } from './execution'
import { atomicWallet, batchRequest } from '../tx/atomic'
export { atomicWallet, supportsAtomic, type Provider } from '../tx/atomic'

// Encoding only. A protocol must supply a validated, simulated atomic plan
// before it can be enabled. No sequential fallback or account upgrade request.
export async function atomicRequest(provider: unknown, plan: Extract<LeveragePlan, { atomicRequired: true }>, walletId?: string) {
  if (plan.quote.deadline * 1000n <= BigInt(Date.now()) || !plan.atomicRequired || plan.user !== plan.receiver || !plan.funded || !plan.calls.length ||
      !await atomicWallet(provider, plan.user, plan.chainId, walletId)) throw new Error('An atomic wallet is required.')
  checkRisk(plan)
  return batchRequest(plan.user, plan.chainId, plan.calls)
}
