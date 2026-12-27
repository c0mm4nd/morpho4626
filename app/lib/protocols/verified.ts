import { isReadOnlyChain } from '../chains'
import { SPARK_SAVINGS } from './savings'
import type { ProtocolId } from './types'

// Apply only to rows matched by the protocol directory. Preserve the deployments
// available in 96a5b2f, including reserves and collateral pairs outside the fork
// samples. The action panels still verify the contracts and position on-chain.
const deployments: Partial<Record<ProtocolId, number[]>> = {
  aave: [1, 10, 56, 137, 143, 196, 8453, 42161],
  spark: [1],
  euler: [1, 56, 130, 143, 8453, 42161],
  fluid: [1, 56, 137, 8453, 42161],
  lista: [1, 56, 4663],
}

export function marketActionsEnabled(protocol: ProtocolId, chainId: number) {
  return !isReadOnlyChain(chainId) && !!deployments[protocol]?.includes(chainId)
}

export function vaultActionsEnabled(protocol: ProtocolId, chainId: number, address: string) {
  if (protocol === 'spark') {
    return !isReadOnlyChain(chainId) && !!SPARK_SAVINGS[chainId]?.some(v =>
      !v.v2 && !v.bridgedAsset && v.address.toLowerCase() === address.toLowerCase())
  }
  // Aave deposits use the reserve panel. Morpho has its own detail routes.
  return protocol !== 'aave' && marketActionsEnabled(protocol, chainId)
}
