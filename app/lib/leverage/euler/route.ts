import { formatUnits, encodeFunctionData, getAddress, maxUint256, parseAbi, zeroAddress, type Address, type Hex } from 'viem'
import { deployments, evcAbi, evk } from '../../lending/euler'
import { debtLimit } from '../../tx/outcomes'
import { subAccount } from '../../vault/earnActions'
import type { Direction, LeveragePlan } from '../execution'
import type { DepositRiskConstraints } from '../types'

// One reviewed Ethereum pair. No token, calldata, spender or receiver from the URL or quote service.
export const [evc, factory] = deployments[1]
export const cv: Address = '0xD8b27CF359b7D15710a5BE299AF6e7Bf904984C2'
export const dv = getAddress('0x797dd80692c3b2dadabce8e30c07fde5307d48a9')
export const weth: Address = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
export const usdc: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
export const pair: Address = '0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc'
export const verifier: Address = '0xB1C777BE7965dCdE810645497CC1e6e5997BD6C5'
export const oracle: Address = '0x83B3b76873D36A28440cF53371dF404c42497136'
export const usd: Address = '0x0000000000000000000000000000000000000348'
export const v2Factory: Address = '0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f'
export const implementation: Address = '0x8Ff1C814719096b61aBf00Bb46EAd0c9A529Dd7D'

export const abi = [...evk, ...evcAbi, ...parseAbi([
  'function getProxyConfig(address) view returns ((bool,address,bytes))',
  'function getCollaterals(address) view returns (address[])',
  'function disableCollateral(address,address)',
  'function hookConfig() view returns (address,uint32)',
  'function LTVLiquidation(address) view returns (uint16)',
  'function getQuote(uint256,address,address) view returns (uint256)',
  'function getReserves() view returns (uint112,uint112,uint32)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function getPair(address,address) view returns (address)',
  'function swap(uint256,uint256,address,bytes)',
  'function repayWithShares(uint256,address) returns (uint256,uint256)',
  'function verifyAmountMinAndDeposit(address,address,uint256,uint256)',
  'function verifyAmountMinAndSkim(address,address,uint256,uint256)',
  'function verifyDebtMax(address,address,uint256,uint256)',
])] as const

export type Request = {
  user: Address; subId: number; direction: Direction; seed: bigint; principal: bigint
  sell: bigint; repayCap: bigint; limits: DepositRiskConstraints; minutes: number
}
export type EulerPlan = Extract<LeveragePlan, { protocol: 'euler' }> & {
  debtMax: bigint; refund: bigint; collateralOut: bigint; impactBps: bigint; block: bigint; simulated: boolean
  netOutput: bigint; netInput: bigint; liquidation: bigint; warnings: string[]
}
export const item = (targetContract: Address, onBehalfOfAccount: Address, data: Hex) =>
  ({ targetContract, onBehalfOfAccount, value: 0n, data })

export function pairOut(x: bigint, rIn: bigint, rOut: bigint) {
  if (x <= 0n || x >= maxUint256 || rIn <= 0n || rOut <= 0n) throw new Error('Direct quote unavailable.')
  return x * 997n * rOut / (1000n * rIn + 997n * x)
}

export function pairIn(q: bigint, rIn: bigint, rOut: bigint) {
  if (q <= 0n || rIn <= 0n || rOut <= q) throw new Error('Insufficient direct liquidity.')
  const divisor = 997n * (rOut - q)
  return (q * rIn * 1000n + divisor - 1n) / divisor
}

// At most two base units per share. Reserve both rounding directions for
// skim (floor) and repayWithShares (ceil). The fixed total output itself caps cost.
export const roundingReserve = 4n
// At exactly four units of headroom, the first block of interest alone
// can make an otherwise valid exit revert. Keep one more unit for accrual.
export const minimumDebt = (roundingReserve + 1n) * 1000n
export const smallExit = 'Debt too small for the exit reserve. In Markets → Euler eUSDC-2, select the same sub-account and eWETH-2. Repay Max with wallet USDC (ordinary wallets supported), then choose Remove collateral → Max.'

export function price(req: Request, reserves: readonly [bigint, bigint, number], debt: bigint, base?: EulerPlan) {
  const { direction, seed, principal } = req
  const open = direction === 'open', exit = direction === 'exit'
  const [d, c] = reserves
  const [x, y] = open ? [d, c] : [c, d]
  const budget = base?.budget ?? debtLimit(debt)
  if (open && principal < minimumDebt) {
    throw new Error(`Borrow at least ${formatUnits(minimumDebt, 6)} USDC. Smaller positions cannot cover full exit rounding and interest.`)
  }
  if (exit && !debt && !budget && !seed && !principal && !req.sell && !req.repayCap) {
    return { inputs: { seed, principal, sell: 0n, repayCap: 0n }, output: 0n, budget, debtMax: 0n }
  }
  if (exit && (debt < minimumDebt || budget < debt + roundingReserve)) throw new Error(smallExit)
  const sell = open ? principal : exit ? base?.inputs.sell ?? pairIn(budget, x, y) : req.sell
  const available = pairOut(sell, x, y)
  const output = base?.quote.output ?? (exit ? budget : available)
  const repayCap = exit ? budget - roundingReserve : req.repayCap
  if (open && (debt || seed <= 0n || seed >= maxUint256 || repayCap || req.sell)) {
    throw new Error('Opening requires an empty sub-account and a positive WETH input.')
  }
  if (!open && output <= roundingReserve * 100n) {
    throw new Error('Amount too small. Share rounding could cost 1% or more. Increase the sale amount.')
  }
  if (!open && (!debt || seed || principal || repayCap <= 0n || (exit ? repayCap < debt || req.sell || req.repayCap : repayCap >= debt) ||
      output < repayCap + roundingReserve)) {
    throw new Error('Check position, repayment cap and sale amount. Allow for share rounding.')
  }
  if (available < output || !output || sell * 997n * 10_000n > (1000n * x + sell * 997n) * 50n) {
    throw new Error('Direct price moved or impact exceeds 0.50%. Refresh or reduce the trade.')
  }
  const debtMax = open ? principal : exit ? 0n : budget - repayCap
  return { inputs: { seed, principal, sell, repayCap }, output, budget, debtMax }
}

export function eulerBatch(req: Request, trade: ReturnType<typeof price>, deadline: bigint) {
  const { user, direction, subId } = req
  if (subId === 0) throw new Error('Use a dedicated EVC sub-account.')
  const account = subAccount(user, subId)
  const { inputs: { seed, sell, repayCap }, output, debtMax } = trade
  const open = direction === 'open'
  const swap = item(pair, user, encodeFunctionData({ abi, functionName: 'swap',
    args: [open ? 0n : output, open ? output : 0n, open ? verifier : dv, '0x'] }))
  const verify = item(verifier, user, encodeFunctionData({ abi, functionName: open ? 'verifyAmountMinAndDeposit' : 'verifyAmountMinAndSkim',
    args: [open ? cv : dv, account, output, deadline] }))
  const debtCheck = item(verifier, user, encodeFunctionData({ abi, functionName: 'verifyDebtMax', args: [dv, account, debtMax, deadline] }))
  const withdrawAll = (vault: Address) => item(vault, account,
    encodeFunctionData({ abi, functionName: 'redeem', args: [maxUint256, user, account] }))
  const items = open ? [
    item(evc, zeroAddress, encodeFunctionData({ abi, functionName: 'enableCollateral', args: [account, cv] })),
    item(evc, zeroAddress, encodeFunctionData({ abi, functionName: 'enableController', args: [account, dv] })),
    item(dv, account, encodeFunctionData({ abi, functionName: 'borrow', args: [sell, pair] })),
    swap, verify, item(cv, user, encodeFunctionData({ abi, functionName: 'deposit', args: [seed, account] })), debtCheck,
  ] : !sell ? [debtCheck] : [
    item(cv, account, encodeFunctionData({ abi, functionName: 'withdraw', args: [sell, pair, account] })),
    swap, verify,
    item(dv, account, encodeFunctionData({ abi, functionName: 'repayWithShares', args: [repayCap, account] })),
    withdrawAll(dv), debtCheck,
  ]
  if (direction === 'exit') items.push(
    item(dv, account, encodeFunctionData({ abi, functionName: 'disableController' })),
    withdrawAll(cv),
    item(evc, zeroAddress, encodeFunctionData({ abi, functionName: 'disableCollateral', args: [account, cv] })),
  )
  return items
}
