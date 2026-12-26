import { erc4626Abi, type Abi, type Address } from 'viem'
import type { TxStep } from '@/lib/tx/useTxFlow'

export type VaultAction = 'deposit' | 'withdraw'

export type VaultActionInput = {
  action: VaultAction
  vault: Address
  asset: Address
  user: Address
  owner?: Address
  amount: bigint
  isMax: boolean
  assetBalance?: bigint
  userAssets?: bigint
  shares?: bigint
  maxWithdraw?: bigint
}

export function planVaultAction(input: VaultActionInput): { steps: TxStep[]; error?: string } {
  const { action, vault, asset, user, amount, isMax } = input
  if (amount <= 0n) return { steps: [] }
  const owner = input.owner ?? user
  const call = (functionName: 'deposit' | 'withdraw' | 'redeem', args: readonly unknown[], label: string): TxStep => ({
    kind: 'call', label, call: { address: vault, abi: erc4626Abi as Abi, functionName, args },
  })
  if (action === 'deposit') {
    if (amount > (input.assetBalance ?? 0n)) return { steps: [], error: 'Exceeds wallet balance' }
    return {
      steps: [
        { kind: 'approve', label: 'Approve asset', token: asset, spender: vault, amount },
        call('deposit', [amount, owner], 'Deposit'),
      ],
    }
  }
  const userAssets = input.userAssets ?? 0n
  if (amount > userAssets) return { steps: [], error: 'Exceeds your deposit' }
  if (input.maxWithdraw != null && amount > input.maxWithdraw) return { steps: [], error: 'Exceeds withdrawable vault liquidity' }
  // Redeeming every share avoids leaving dust when the user withdraws their whole position.
  if (isMax && amount >= userAssets && input.shares) return { steps: [call('redeem', [input.shares, user, owner], 'Withdraw all')] }
  return { steps: [call('withdraw', [amount, user, owner], 'Withdraw')] }
}
