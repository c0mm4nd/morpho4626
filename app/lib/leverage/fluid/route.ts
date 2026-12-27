import { encodePacked, getAddress, minInt256, parseAbi, type Address } from 'viem'
import { operate } from '../../lending/fluid'
import type { ContractCall } from '../../tx/useTxFlow'
import type { ExecutionPlan, LeveragePlan, Permission } from '../execution'
import { withPermission } from '../permissions'
import { router, usdc, weth } from '../pool/route'

export const vault = getAddress('0x1982cc7b1570c2503282d0a0b41f69b3b28fdcc3')
export const liquidity = '0x52Aa899454998Be5b000Ad077a46Bbe360F4e497'
export const factory = '0x324c5Dc1fC42c7a4D43d92df1eBA58a54d13Bf2d'
export const wsteth = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0'
export const wstPair = '0x109830a1AAaD605BbF02a9dFA7B0B92EC2FB7dAa'
export const market = {
  chainId: 1, fluid: { id: '14', type: '1', address: vault },
  collateral: { address: wsteth, decimals: 18, symbol: 'wstETH' },
  loan: { address: usdc, decimals: 6, symbol: 'USDC' },
} as const
export const dex = parseAbi([
  'function exactInput((bytes,address,uint256,uint256,uint256)) payable returns (uint256)',
  'function quoteExactInput(bytes,uint256) returns (uint256)',
  'function quoteExactOutput(bytes,uint256) returns (uint256)',
])
export const path = (open: boolean) => encodePacked(['address', 'uint24', 'address', 'uint24', 'address'],
  open ? [usdc, 500, weth, 100, wsteth] : [wsteth, 100, weth, 500, usdc])

export type FluidRequest = ExecutionPlan['inputs'] & Pick<ExecutionPlan, 'user' | 'limits' | 'direction'> & {
  nft: bigint; minutes: number; slippageBps: bigint
}
export type FluidPlan = Extract<LeveragePlan, { protocol: 'fluid' }> & {
  block: bigint; rate: bigint; warnings: string[]; paid: bigint; returned: bigint; interimHealth: bigint
  costBps: bigint; roundingBps: bigint; feeBps: number; gap: number; minimumBorrowing: bigint
}

export function fluidCalls({ user, nft, direction, inputs, quote }: Pick<FluidPlan, 'user' | 'nft' | 'direction' | 'inputs' | 'quote'>) {
  const open = direction === 'open', exit = direction === 'exit'
  const { sell, repayCap } = inputs
  const action = (col: bigint, debt: bigint): ContractCall => ({
    address: vault, abi: operate, functionName: 'operate', args: [nft, col, debt, user],
  })
  const grant = (token: Address, spender: Address, amount: bigint): Permission => ({ kind: 'allowance', token, spender, amount })
  const swap = grant(open ? usdc : wsteth, router, sell)
  const payment = grant(open ? wsteth : usdc, vault, open ? quote.minimum : repayCap)
  // Always overwrite the inclusion-time allowance, including an existing exact K.
  const calls = [
    open ? action(0n, sell) : action(-sell, 0n),
    ...withPermission(swap, undefined, { address: router, abi: dex, functionName: 'exactInput',
      args: [[path(open), user, quote.deadline, sell, quote.minimum]] }),
    ...withPermission(payment, undefined, open ? action(quote.minimum, 0n)
      : exit ? action(minInt256, minInt256) : action(0n, -repayCap)),
  ]
  return { calls, permissions: [swap, payment] }
}
