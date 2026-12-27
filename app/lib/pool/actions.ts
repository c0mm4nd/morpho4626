import { batchRepayment } from '../tx/atomic'
import { maxUint256, parseAbi, type Address } from 'viem'
import type { ActionPlan } from '@/lib/tx/guarded'
import { borrowOutcome, debtLimit } from '@/lib/tx/outcomes'
import { healthRisk } from '@/lib/tx/health'
import { poolSettlement } from '@/lib/tx/settlement'
import type { TxStep } from '@/lib/tx/useTxFlow'
import { accountData, balance, min, scaled, WAD, type Position, type reserveConfig } from './math'

export const poolWrites = parseAbi([
  'function supply(address,uint256,address,uint16)',
  'function borrow(address,uint256,uint256,uint16,address)',
  'function withdraw(address,uint256,address) returns (uint256)',
  'function repay(address,uint256,uint256,address) returns (uint256)',
  'function setUserUseReserveAsCollateral(address,bool)',
])
export type PoolState = {
  pool: Address; asset: Address; user: Address; wallet: bigint; allowance: bigint; modern: boolean; mode: number
  isolation: 'legacy' | 'removed' | 'unknown'
  reserve: Position & ReturnType<typeof reserveConfig> & { modeBorrowable: boolean }
  others: (Position & { token?: Address; scaledSupply?: bigint })[]; health: bigint; available: bigint; liquidity: bigint
  supplyIndex: bigint; debtIndex: bigint; scaledSupply: bigint; scaledDebt: bigint
  totalScaledSupply: bigint; totalScaledDebt: bigint; stableTotal: bigint
}
export type PoolAction = 'supply' | 'withdraw' | 'borrow' | 'repay' | 'enable' | 'disable'
export type PoolInput = { action: PoolAction; amount: bigint; full: boolean; symbol?: string }
type PoolPlan = ActionPlan & { next?: Position; warning?: boolean; notice?: string; approvalLimit?: bigint }

function canEnable({ reserve: r, others }: PoolState) {
  return !!r.ltv && !!r.threshold && !others.some(p => p.collateral && (p.ceiling || r.ceiling))
}

function project(s: PoolState, { action, amount, full }: PoolInput) {
  const { reserve: r, modern, supplyIndex, debtIndex } = s
  const next: Position = { ...r }
  let delta = 0n
  if (action === 'supply' || action === 'withdraw') {
    const burn = action === 'withdraw'
    delta = full && burn ? s.scaledSupply : scaled(amount, supplyIndex, modern, burn)
    next.supplied = balance(s.scaledSupply + (burn ? -delta : delta), supplyIndex, modern, false)
    if (!next.supplied) next.collateral = false
    else if (!r.supplied && !r.ceiling && canEnable(s)) next.collateral = true
  } else if (action === 'borrow' || action === 'repay') {
    const mint = action === 'borrow'
    delta = full && !mint ? s.scaledDebt : scaled(amount, debtIndex, modern, mint)
    next.debt = balance(s.scaledDebt + (mint ? delta : -delta), debtIndex, modern, true)
  } else next.collateral = action === 'enable'
  return { next, delta, ...accountData([...s.others, next], modern) }
}

export function poolMax(s: PoolState, action: PoolAction) {
  const r = s.reserve
  if (action === 'repay') return min(r.debt, s.wallet)
  if (action === 'borrow') return min(s.available * r.unit / r.price, s.liquidity)
  if (action !== 'withdraw') return s.wallet
  let hi = min(s.liquidity, r.supplied), lo = 0n
  if (!r.collateral || s.health === maxUint256) return hi
  if (r.ltv && s.others.some(p => p.collateral && !p.ltv)) return 0n
  // Search in token base units, including scaled burn rounding and all other collaterals.
  while (lo < hi) {
    const amount = (lo + hi + 1n) / 2n
    if (project(s, { action, amount, full: amount === r.supplied }).health >= WAD) lo = amount
    else hi = amount - 1n
  }
  return lo
}

export function planPool(s: PoolState, input: PoolInput, confirmedLimit?: bigint): PoolPlan {
  const { pool, asset, user, reserve: r, modern } = s
  const { action, full } = input
  const amount = full ? action === 'withdraw' ? r.supplied : r.debt : input.amount
  let approvalLimit: bigint | undefined
  let notice: string | undefined
  const toggle = action === 'enable' || action === 'disable'
  const fail = (error: string): PoolPlan => ({ error, steps: [] })
  if (!r.active) return fail('Inactive reserve')
  if (r.paused) return fail('Reserve paused')
  if (r.frozen && (action === 'supply' || action === 'borrow')) return fail('Reserve frozen')
  if (!toggle && amount >= maxUint256) return fail('Enter a finite amount.')
  if (!toggle && amount <= 0n) return { steps: [] }
  if ((action === 'supply' || action === 'repay') && amount > s.wallet) return fail('Exceeds wallet balance')
  if (full && action !== 'withdraw' && action !== 'repay') return fail('Invalid Max operation')
  if (action === 'repay' && !r.debt) return fail('No variable debt to repay.')
  if (action === 'withdraw' && amount > r.supplied) return fail('Exceeds supply')
  if ((action === 'withdraw' || action === 'borrow') && amount > s.liquidity) return fail('Insufficient Pool liquidity')
  if (toggle && (!r.supplied || (action === 'enable') === r.collateral)) return fail('Check your supply and current collateral setting.')
  if (action === 'enable' && !canEnable(s)) {
    if (!r.ltv || !r.threshold || s.isolation === 'legacy') return fail('Collateral unavailable under the current LTV, isolation or e-mode rules.')
    notice = 'The Pool simulation will check collateral eligibility in isolation mode.'
  }
  const { next, health, delta, debt, collateral, ltv } = project(s, { ...input, amount, full: full || (action === 'repay' && amount >= r.debt) })
  if (!toggle && !delta) return fail('Amount too small after index rounding')
  const limits = healthRisk(health)
  if (limits.error) return { ...fail(limits.error), health, next }
  if ((action === 'withdraw' || action === 'disable') && r.collateral && debt && r.ltv && s.others.some(p => p.collateral && !p.ltv)) {
    return fail('Remove zero-LTV collateral first.')
  }
  if (action === 'supply' && r.supplyCap) {
    const total = modern ? balance(s.totalScaledSupply + delta, s.supplyIndex, true, false)
      : balance(s.totalScaledSupply, s.supplyIndex, false, false) + amount
    if (total > r.supplyCap) return fail('Supply cap exceeded')
  }
  if (action === 'borrow') {
    if (s.mode && !r.modeBorrowable) return fail('Not borrowable in your e-mode category')
    if (!r.borrowing && !(modern && s.mode && r.modeBorrowable)) return fail('Borrowing disabled')
    const total = modern ? balance(s.totalScaledDebt + delta, s.debtIndex, true, true)
      : balance(s.totalScaledDebt, s.debtIndex, false, true) + amount + s.stableTotal
    if (r.borrowCap && total > r.borrowCap) return fail('Borrow cap exceeded')
    if (s.others.some(p => (p.debt || p.stableDebt) && (p.siloed || r.siloed))) notice = 'Siloed debt cannot coexist with other borrowing.'
    const isolated = [...s.others, r].find(p => p.collateral && p.ceiling)
    if (isolated && !notice) {
      if (!r.borrowInIsolation) notice = 'Not borrowable in isolation mode'
      else if (isolated.isolationDebt + amount * 100n / r.unit > isolated.ceiling) notice = 'Isolation debt ceiling exceeded'
    }
    if (notice && s.isolation === 'legacy') return fail(notice)
    if (notice) notice = `Possible restriction (${notice}). Pool simulation will check before signing.`
    if (!ltv || debt * 10000n > collateral * ltv || amount * r.price > s.available * r.unit) return fail('Exceeds available borrowing power')
  }
  const steps: TxStep[] = []
  const approve = (amount: bigint, label: string) => steps.push({ kind: 'approve', token: asset, spender: pool, amount, label })
  const call = (functionName: string, args: readonly unknown[], label: string) =>
    steps.push({
      kind: 'call', label, call: { address: pool, abi: poolWrites, functionName, args },
      settle: action === 'repay' || action === 'withdraw'
        ? poolSettlement(pool, user, asset, r.unit.toString().length - 1, input.symbol ?? 'tokens', action === 'repay', input.amount, full) : undefined,
      expectedResult: !full && action === 'withdraw' ? amount : undefined,
      maximumResult: !full && action === 'repay' ? amount : undefined,
    })
  if (action === 'supply') {
    approve(amount, 'Approve supply')
    call('supply', [asset, amount, user, 0], 'Supply')
  } else if (action === 'repay') {
    const limit = min(debtLimit(r.debt), s.wallet)
    // Keep the signed budget fixed as interest accrues. Never enlarge it on refresh.
    approvalLimit = full ? min(confirmedLimit ?? limit, limit) : amount
    if (full && r.debt > approvalLimit) return fail('Debt exceeds the approved budget. Review the new preview.')
    approve(approvalLimit, 'Approve repayment')
    call('repay', [asset, full ? maxUint256 : amount, 2n, user], full ? 'Repay all' : 'Repay')
    approve(0n, 'Revoke remaining allowance')
  } else if (action === 'withdraw') call('withdraw', [asset, full ? maxUint256 : amount, user], full ? 'Withdraw all' : 'Withdraw')
  else if (action === 'borrow') call('borrow', [asset, amount, 2n, 0, user], 'Borrow')
  else call('setUserUseReserveAsCollateral', [asset, next.collateral], next.collateral ? 'Enable collateral' : 'Disable collateral')
  return {
    steps: full && action === 'repay' ? batchRepayment(steps) : steps, health, next, notice, approvalLimit, warning: limits.warning,
    confirmedAmount: toggle || full ? undefined : amount,
    sharesReceived: action === 'supply' ? delta : undefined,
    sharesSpent: action === 'withdraw' ? delta : undefined,
    assetsReceived: action === 'withdraw' || action === 'borrow' ? amount : undefined,
    borrow: action === 'borrow' ? borrowOutcome(r.debt, amount, next.debt) : undefined,
    repayCollateral: full && action === 'repay'
      ? [s.mode, r.collateral, s.scaledSupply, ...s.others.filter(p => p.collateral).map(p => [p.token, p.scaledSupply].join(':'))].join('/')
      : undefined,
    debtAfter: next.debt, scaledPrincipal: s.scaledDebt, repayAll: full && action === 'repay' ? amount : undefined,
  }
}
