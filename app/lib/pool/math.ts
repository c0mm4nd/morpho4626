import { maxUint256 } from 'viem'

export const WAD = 10n ** 18n
export const WARNING = 105n * WAD / 100n
export const RAY = 10n ** 27n
export const min = (a: bigint, b: bigint) => a < b ? a : b
const half = (n: bigint, d: bigint) => (n + d / 2n) / d
const ceil = (n: bigint, d: bigint) => (n + d - 1n) / d

export type Position = {
  collateral: boolean; supplied: bigint; debt: bigint; stableDebt: bigint
  ltv: bigint; threshold: bigint; price: bigint; unit: bigint
  ceiling: bigint; isolationDebt: bigint; siloed: boolean
}

// Aave v3.5+ TokenMath uses floor for aTokens, ceil for variable debt. SparkLend
// uses the legacy half-up rayDiv/rayMul for both. Apply rounding at each step.
export function scaled(amount: bigint, index: bigint, modern: boolean, up: boolean) {
  return modern ? up ? ceil(amount * RAY, index) : amount * RAY / index : half(amount * RAY, index)
}

export function balance(shares: bigint, index: bigint, modern: boolean, debt: boolean) {
  return modern ? debt ? ceil(shares * index, RAY) : shares * index / RAY : half(shares * index, RAY)
}

// GenericLogic.calculateUserAccountData. Computing from the Pool's rounded average
// threshold loses information when a second collateral is enabled or removed.
export function accountData(positions: Position[], modern: boolean) {
  let collateral = 0n, debt = 0n, weighted = 0n, borrowing = 0n
  for (const p of positions) {
    if (p.collateral && (modern || p.threshold)) {
      const value = p.supplied * p.price / p.unit
      collateral += value
      weighted += value * p.threshold
      borrowing += value * p.ltv
    }
    const owed = (p.debt + p.stableDebt) * p.price
    debt += modern ? ceil(owed, p.unit) : owed / p.unit
  }
  const threshold = collateral ? weighted / collateral : 0n
  const ltv = collateral ? borrowing / collateral : 0n
  const health = !debt ? maxUint256 : modern
    ? half(weighted * WAD, debt) / 10000n
    : half(half(collateral * threshold, 10000n) * WAD, debt)
  return { collateral, debt, threshold, ltv, health }
}

export function reserveConfig(config: bigint) {
  const bits = (offset: bigint, width = 1n) => (config >> offset) & ((1n << width) - 1n)
  const unit = 10n ** bits(48n, 8n)
  return {
    unit, ltv: bits(0n, 16n), threshold: bits(16n, 16n),
    active: !!bits(56n), frozen: !!bits(57n), borrowing: !!bits(58n), paused: !!bits(60n),
    borrowInIsolation: !!bits(61n), siloed: !!bits(62n),
    borrowCap: bits(80n, 36n) * unit, supplyCap: bits(116n, 36n) * unit,
    factor: bits(64n, 16n), category: Number(bits(168n, 8n)), ceiling: bits(212n, 40n),
  }
}

// ReserveLogic.updateState accrues fees to the treasury before checking supply caps.
export function pendingTreasury(debt: bigint, previous: bigint, index: bigint, income: bigint, factor: bigint, modern: boolean) {
  const interest = modern ? debt * (index - previous) / RAY
    : balance(debt, index, false, true) - balance(debt, previous, false, true)
  return scaled(half(interest * factor, 10000n), income, modern, false)
}
