import { erc20Abi, maxUint256, parseAbi, type Address } from 'viem'
import type { ContractCall } from '../tx/useTxFlow'
import type { Permission } from './execution'

const credit = parseAbi([
  'function borrowAllowance(address,address) view returns (uint256)',
  'function approveDelegation(address,uint256)',
])

export function permissionRead(owner: Address, { kind, token, spender }: Omit<Permission, 'amount'>) {
  const args = [owner, spender] as const
  return kind === 'delegation'
    ? { address: token, abi: credit, functionName: 'borrowAllowance', args } as const
    : { address: token, abi: erc20Abi, functionName: 'allowance', args } as const
}

// Inside an atomic wallet call only. Clean up even if the consumer capped
// the payment and did not exhaust the exact grant.
export function withPermission(grant: Permission, current: bigint | undefined, consume: ContractCall): ContractCall[] {
  if (grant.amount <= 0n || grant.amount >= maxUint256) throw new Error('An exact positive grant is required.')
  const change = (value: bigint): ContractCall => ({
    address: grant.token, args: [grant.spender, value],
    ...(grant.kind === 'delegation' ? { abi: credit, functionName: 'approveDelegation' } : { abi: erc20Abi, functionName: 'approve' }),
  })
  // For allowance-bounded pulls the inclusion-time allowance is unknown.
  // Only fixed-amount calls may omit a reset when the preview read zero.
  const reset = current === 0n ? [] : [change(0n)]
  return [...reset, change(grant.amount), consume, change(0n)]
}
