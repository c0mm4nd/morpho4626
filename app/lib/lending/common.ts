import { erc20Abi, getAddress, isAddressEqual, maxUint256, type Address, type PublicClient } from 'viem'
import type { MarketAction } from '../blue/marketActions'
import { min } from '../pool/math'
import type { TokenRef } from '../protocols/types'
import type { ActionPlan } from '../tx/guarded'
import { debtLimit } from '../tx/outcomes'
import { filled, transfers } from '../tx/settlement'
import type { TxStep } from '../tx/useTxFlow'

export type Input = { action: MarketAction; amount: bigint; full: boolean }
export type Plan = ActionPlan & {
  collateralAfter?: bigint; suppliedAfter?: bigint; budget?: bigint; warning?: boolean; note?: string
}
export type Token = { address: Address; symbol: string; decimals: number; balance: bigint; spender: Address }
export type MarketState = {
  blockNumber: bigint
  loan: Token; collateral: Token; debt: bigint; deposited: bigint; supplied?: bigint; health: bigint
  minimum: bigint; max: Partial<Record<MarketAction, bigint>>; description?: string
  quote: (input: Input, confirmed?: Plan) => Promise<Plan>
}
export const deny = (error: string): Plan => ({ steps: [], error })
export const unleveraged = maxUint256
export { risk } from '../tx/health'

export async function readToken(client: PublicClient, blockNumber: bigint, user: Address, address: Address, spender: Address, listed?: TokenRef): Promise<Token> {
  if (/^0x(e{40}|0{40})$/i.test(address)) throw new Error('Only wrapped ERC-20 assets are supported.')
  const base = { address, abi: erc20Abi }
  const [decimals, symbol, balance] = await client.multicall({ blockNumber, allowFailure: false, contracts: [
    { ...base, functionName: 'decimals' }, { ...base, functionName: 'symbol' }, { ...base, functionName: 'balanceOf', args: [user] },
  ] })
  if (listed && (!isAddressEqual(getAddress(listed.address), address) || listed.decimals !== decimals)) throw new Error('Listed asset or decimals differ from the contract.')
  return { address, decimals, symbol, balance, spender }
}

// Keep the reviewed ceiling through all rechecks, even if interest has accrued.
export function repaymentBudget(debt: bigint, balance: bigint, confirmed?: Plan) {
  return min(min(debtLimit(debt), balance), confirmed?.budget ?? maxUint256)
}

export function revokeRemaining(token: Address, spender: Address): TxStep {
  // Non-exact approvals skip any allowance >= amount, including positive dust.
  return { kind: 'approve', token, spender, amount: 0n, exact: true, label: 'Revoke remaining allowance' }
}

export function approve(token: Token, amount: bigint): TxStep {
  if (!amount) return revokeRemaining(token.address, token.spender)
  return { kind: 'approve', token: token.address, spender: token.spender, amount,
    label: 'Approve ' + token.symbol }
}

export function reportFill(steps: TxStep[], token: Token, user: Address, input: Input) {
  const repay = input.action === 'repay'
  if (!repay && input.action !== 'withdraw' && input.action !== 'withdrawCollateral' && input.action !== 'borrow') return
  for (const step of steps) if (step.kind === 'call') step.settle = receipt => {
    const amount = repay ? transfers(receipt, token.address, user) : transfers(receipt, token.address, undefined, user)
    if (amount) return filled(repay ? 'Repaid' : input.action === 'borrow' ? 'Borrowed' : 'Withdrew',
      amount, input.amount, token.decimals, token.symbol, repay && input.full, input.full)
  }
}
