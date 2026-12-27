import { maxUint256 } from 'viem'
import { planFluid, type FluidState } from '../../lending/fluid'
import { advanceFluid, fluidFee, fullCost } from '../../lending/fluidMath'
import { fluidHealth } from '../../protocols/fluid'
import { debtLimit, type Outcomes } from '../../tx/outcomes'
import { oracleCost, roundingWarning } from '../cost'
import type { ExecutionPlan, RiskPosition } from '../execution'
import type { FluidRequest } from './route'

export function project(s: FluidState, direction: FluidRequest['direction'], inputs: ExecutionPlan['inputs'],
  quote: ExecutionPlan['quote'], oldLimit = debtLimit(s.debt)) {
  const open = direction === 'open', exit = direction === 'exit'
  const { principal, sell, repayCap } = inputs
  const interest = oldLimit - s.debt
  if (interest < 0n) throw Error('Old debt exceeds the confirmed interest budget.')
  const risk = (collateral: bigint, debt: bigint): RiskPosition => ({
    collateral, debt, health: fluidHealth(collateral, debt, s.price, s.lt) ?? maxUint256,
    ltv: debt ? (debt * 10n ** 45n + collateral * s.price - 1n) / (collateral * s.price) : 0n,
  })
  const before = risk(s.deposited, s.debt)
  const warnings = new Set<string>()
  let roundingBps = 0n
  function rounding(cost: bigint, value: bigint) {
    const warning = roundingWarning(cost, value)
    if (warning) warnings.add(warning)
    if (cost > value) {
      const loss = ((cost - value) * 10000n + cost - 1n) / cost
      if (loss > roundingBps) roundingBps = loss
    }
  }

  // Validate the first operation with no credit for the future swap proceeds.
  const first = planFluid(s, { action: open ? 'borrow' : 'withdrawCollateral', amount: sell, full: false })
  if (first.error || !first.steps.length) throw Error(first.error || 'Initial Fluid operation unavailable.')
  const mid = advanceFluid(s, open ? 0n : -sell, principal, s.fee)
  const interim = risk(mid.collateralAfter, mid.debtAfter + interest)
  if (interim.debt * 10n ** 31n > interim.collateral * s.price * BigInt(s.maxLimit) ||
      interim.debt * 10n ** 31n > interim.collateral * s.operatePrice * BigInt(s.factor) ||
      interim.health < 10n ** 18n) throw Error('Insufficient collateral for the first operation including interest.')
  const updated = { ...s, ...mid.next, deposited: mid.collateralAfter, debt: mid.debtAfter,
    collateral: { ...s.collateral, balance: quote.minimum }, loan: { ...s.loan, balance: quote.minimum } }
  const paid = exit ? fullCost(updated) : repayCap
  const returned = exit ? updated.deposited - 1n : 0n
  if (exit && (paid > repayCap || returned < s.collateralMinimum || sell + returned > s.withdrawable)) {
    throw Error('Full exit exceeds the budget, withdrawal gap or Liquidity limits.')
  }
  const second = planFluid(updated, { action: open ? 'supplyCollateral' : 'repay', amount: open ? quote.minimum : paid, full: exit })
  if (second.error || !second.steps.length) throw Error(second.error || 'Second Fluid operation unavailable.')
  const finalDebt = second.debtAfter!
  const worst = risk(exit ? 0n : second.collateralAfter!, exit ? 0n : finalDebt + interest)
  if (direction === 'partial' && (!worst.debt || worst.ltv >= before.ltv)) throw Error('Repay more or sell less to reduce LTV.')
  const legs: Outcomes[] = [{ borrow: first.borrow, assetsReceived: sell, debtAfter: mid.debtAfter, health: interim.health }]
  const cv = (c: bigint) => c * s.price
  const dv = (d: bigint) => d * 10n ** 27n
  const fee = fluidFee(s, principal, s.fee)
  let costBps: bigint
  if (open) {
    const added = finalDebt - s.debt, net = worst.collateral - s.deposited
    rounding(added - fee, principal)
    rounding(quote.minimum, net)
    costBps = oracleCost(dv(added), cv(net + quote.output - quote.minimum))
    oracleCost(dv(added), cv(net))
    legs.push({ redeemable: net, sharesReceived: advanceFluid(updated, quote.minimum, 0n, s.fee).next.collateralRaw - s.collateralRaw,
      debtAfter: finalDebt })
  } else {
    const spent = s.deposited - (exit ? returned : worst.collateral)
    const reduced = s.debt - finalDebt
    rounding(spent, sell)
    rounding(paid, reduced)
    costBps = oracleCost(cv(spent), dv(quote.output - paid + reduced))
    oracleCost(cv(spent), dv(quote.minimum - paid + reduced))
    legs.push({ sharesSpent: s.collateralRaw - mid.next.collateralRaw, redeemable: exit ? returned : worst.collateral,
      assetsReceived: reduced, repayAll: exit ? paid : undefined, debtAfter: finalDebt })
  }
  return { before, worst, legs, paid, returned, costBps, roundingBps, interimHealth: interim.health, warnings: [...warnings] }
}
