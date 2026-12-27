import { checkRisk, type LeveragePlan } from './execution'
import { encodeFunctionData, toHex, type Address } from 'viem'

export type Provider = { request: (args: { method: string; params: unknown[] }) => Promise<unknown> }

export function supportsAtomic(result: unknown, chainId: number) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false
  const entries = result as Record<string, { atomic?: { status?: unknown } }>
  // EIP-5792 reserves 0x0 for global capabilities. "ready" requires an upgrade.
  const local = entries[toHex(chainId)]
  const atomic = local && Object.hasOwn(local, 'atomic') ? local.atomic : entries['0x0']?.atomic
  return atomic?.status === 'supported'
}

export async function atomicWallet(provider: unknown, account: Address, chainId: number) {
  try {
    const result = await (provider as Provider).request({ method: 'wallet_getCapabilities', params: [account, [toHex(chainId)]] })
    return supportsAtomic(result, chainId)
  } catch {
    return false
  }
}

// Encoding only. A protocol must supply a validated, simulated atomic plan
// before it can be enabled. No sequential fallback or account upgrade request.
export async function atomicRequest(provider: unknown, plan: Extract<LeveragePlan, { atomicRequired: true }>) {
  if (plan.quote.deadline * 1000n <= BigInt(Date.now()) || !plan.atomicRequired || plan.user !== plan.receiver || !plan.funded || !plan.calls.length ||
      !await atomicWallet(provider, plan.user, plan.chainId)) throw new Error('An atomic wallet is required.')
  checkRisk(plan)
  return {
    method: 'wallet_sendCalls',
    params: [{
      version: '2.0.0', chainId: toHex(plan.chainId), from: plan.user, atomicRequired: true,
      calls: plan.calls.map(call => ({ to: call.address, data: encodeFunctionData(call), value: toHex(call.value ?? 0n) })),
    }],
  } as const
}
