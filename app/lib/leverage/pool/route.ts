import { encodeAbiParameters, encodeFunctionData, encodePacked, keccak256, maxUint256, parseAbi,
  parseAbiParameters, zeroAddress, zeroHash, type Address, type Hex } from 'viem'
import { poolWrites } from '../../pool/actions'
import type { ContractCall } from '../../tx/useTxFlow'
import type { LeveragePlan, Permission, ExecutionPlan } from '../execution'
import { withPermission } from '../permissions'
import type { DepositRiskConstraints } from '../types'

export const weth = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
export const usdc = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
export const markets = {
  aave: {
    label: 'Aave v3 Core', pool: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
    aToken: '0x4d5F47FA6A74757f35C14fD3a6Ef8E3C9BC514E8', variable: '0x72E95b8931767C79bA4EeE721354d6E99a61D004',
    cash: '0x98C23E9d8f34FEFb1B7BD6a91B7FF122F4e16F5c',
  },
  spark: {
    label: 'SparkLend', pool: '0xC13e21B648A5Ee794902342038FF3aDAB66BE987',
    aToken: '0x59cD1C87501baa753d0B5B5Ab5D8416A45cD71DB', variable: '0x7B70D04099CB9cfb1Db7B6820baDAfB4C5C70A67',
    cash: '0x377C3bd93f2a2984E1E7bE6A5C22c525eD4A4815',
  },
} as const
export const router = '0xE592427A0AEce92De3Edee1F18E0157C05861564'
export const pair = '0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640'
export const quoter = '0xb27308f9F90D607463bb33eA1BeBb41C27CE5AB6'
export const morpho = '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb'
export const bundler = '0x6566194141eefa99Af43Bb5Aa71460Ca2Dc90245'
export const ga = '0x4A6c312ec70E8747a587EE860a0353cd42Be0aE0'
export const migration = '0xb09e40EbE31b738fbf20289270a397118707D475'
export const adapter = '0x03b5259Bd204BfD4A616E5B79b0B786d90c6C38f'
export const augustus = '0x6A000F20005980200259B80c5102003040001068'
export type Protocol = keyof typeof markets
export type PoolRequest = ExecutionPlan['inputs'] & {
  user: Address; protocol: Protocol; atomic: boolean; direction: ExecutionPlan['direction']
  limits: DepositRiskConstraints; minutes: number; slippageBps: bigint
}
export type PoolPlan = Extract<LeveragePlan, { poolSnapshot: Hex }> & {
  block: bigint; warnings: string[]; costBps: bigint; roundingBps: bigint; paid: bigint; returned: bigint
  scaledSupply: bigint; scaledDebt: bigint; rate: bigint; interimHealth: bigint
}
const abi = parseAbi([
  'function exactInput((bytes,address,uint256,uint256,uint256)) payable returns (uint256)',
  'function multicall((address,bytes,uint256,bool,bytes32)[])',
  'function morphoFlashLoan(address,uint256,bytes)',
  'function erc20Transfer(address,address,uint256)',
  'function erc20TransferFrom(address,address,uint256)',
  'function aaveV3Repay(address,uint256,uint256,address)',
  'function aaveV3Withdraw(address,uint256,address)',
  'function swapExactAmountInOnUniswapV3((address,address,uint256,uint256,uint256,bytes32,address,bytes),uint256,bytes)',
  'function sell(address,bytes,address,address,bool,(uint256,uint256,uint256),address)',
])
export const path = (open: boolean) => encodePacked(['address', 'uint24', 'address'], open ? [usdc, 500, weth] : [weth, 500, usdc])
type Trade = Pick<PoolPlan, 'user' | 'protocol' | 'direction' | 'inputs' | 'quote'>

export function directCalls({ user, protocol, direction, inputs, quote }: Trade, current: bigint[]) {
  const pool = markets[protocol].pool
  const open = direction === 'open', exit = direction === 'exit'
  const { sell, seed, repayCap, principal } = inputs
  const calls: ContractCall[] = [], permissions: Permission[] = []
  const action = (functionName: string, ...args: unknown[]) => ({ address: pool, abi: poolWrites, functionName, args })
  function spend(token: Address, amount: bigint, call: ContractCall, allowance: bigint | undefined) {
    const grant = { kind: 'allowance', token, spender: call.address, amount } as const
    permissions.push(grant)
    calls.push(...withPermission(grant, allowance, call))
  }
  if (open) {
    if (seed) spend(weth, seed, action('supply', weth, seed, user, 0), current[0])
    calls.push(action('borrow', usdc, principal, 2n, 0, user))
  } else calls.push(action('withdraw', weth, sell, user))
  spend(open ? usdc : weth, sell, { address: router, abi, functionName: 'exactInput',
    args: [[path(open), user, quote.deadline, sell, quote.minimum]] }, current[1])
  if (open) spend(weth, quote.minimum, action('supply', weth, quote.minimum, user, 0), seed ? 0n : current[0])
  else {
    spend(usdc, repayCap, action('repay', usdc, exit ? maxUint256 : repayCap, 2n, user), exit ? undefined : current[0])
    if (exit) calls.push(action('withdraw', weth, maxUint256, user))
  }
  return { calls, permissions }
}

// The immutable Core migration adapter can only repay and withdraw. All
// parameters, including the single Uni V3 hop and zero partner fee, are local.
export function flashCalls({ user, protocol, direction, inputs: { sell, repayCap }, quote }: Trade) {
  if (protocol !== 'aave' || direction !== 'partial') throw Error('No verified flash adapter for this operation.')
  const token = markets.aave.aToken
  const data = (functionName: string, ...args: unknown[]) => encodeFunctionData({ abi, functionName, args } as Omit<ContractCall, 'address'>)
  const entry = (to: Address, call: Hex, hash: Hex = zeroHash) => [to, call, 0n, false, hash] as const
  const move = (from: Address, asset: Address, to: Address, amount = maxUint256) =>
    entry(from, data('erc20Transfer', asset, to, amount))
  const pools = encodeAbiParameters(parseAbiParameters('address,address,uint256'), [usdc, weth, 500n])
  const swap = data('swapExactAmountInOnUniswapV3',
    [weth, usdc, sell, quote.minimum, quote.output, zeroHash, zeroAddress, pools], 0n, '0x')
  const inner = encodeAbiParameters(parseAbiParameters('(address,bytes,uint256,bool,bytes32)[]'), [[
    move(ga, usdc, migration, repayCap),
    entry(migration, data('aaveV3Repay', usdc, repayCap, 2n, user)),
    entry(ga, data('erc20TransferFrom', token, migration, sell)),
    entry(migration, data('aaveV3Withdraw', weth, maxUint256, adapter)),
    entry(adapter, data('sell', augustus, swap, weth, usdc, false, [164n, 196n, 228n], ga)),
    move(adapter, weth, user), move(adapter, usdc, user), move(migration, usdc, user), move(migration, weth, user),
  ]])
  const flash = entry(ga, data('morphoFlashLoan', usdc, repayCap, inner), keccak256(inner))
  const calls: ContractCall[] = [{ address: bundler, abi, functionName: 'multicall', args: [[flash, move(ga, usdc, user)]] }]
  const permissions: Permission[] = [{ kind: 'allowance', token, spender: ga, amount: sell }]
  return { calls, permissions }
}
