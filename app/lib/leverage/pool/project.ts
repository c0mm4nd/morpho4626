import { maxUint256 } from 'viem'
import { planPool, type PoolAction, type PoolState } from '../../pool/actions'
import { accountData, min, WAD } from '../../pool/math'
import { debtLimit, type Outcomes } from '../../tx/outcomes'
import { oracleCost, roundingWarning } from '../cost'
import type { ExecutionPlan, RiskPosition } from '../execution'
import type { PoolRequest } from './route'
import type { PairState } from './state'

export function project(state: PairState, req: PoolRequest, inputs: ExecutionPlan['inputs'], quote: ExecutionPlan['quote'],
  oldDebtLimit = debtLimit(state.d.reserve.debt)) {
  const { direction, atomic } = req
  const open = direction === 'open', exit = direction === 'exit'
  const { seed, principal, sell, repayCap } = inputs
  const c: PoolState = { ...state.c }, d: PoolState = { ...state.d }
  const warnings = new Set<string>(), legs: Outcomes[] = []
  let roundingBps = 0n, interimHealth = maxUint256
  function loss(input: bigint, output: bigint) {
    const warning = roundingWarning(input, output)
    if (warning) warnings.add(warning)
    if (input > output) {
      const bps = ((input - output) * 10000n + input - 1n) / input
      if (bps > roundingBps) roundingBps = bps
    }
  }
  function position(debt = d.reserve.debt): RiskPosition {
    const account = accountData([c.reserve, { ...d.reserve, debt }], c.modern)
    return { collateral: c.reserve.supplied, debt, health: account.health,
      ltv: !account.debt ? 0n : !account.collateral ? maxUint256 : (account.debt * WAD + account.collateral - 1n) / account.collateral }
  }
  // Reuse the base-market projection *in execution order*. No credit for
  // the swap proceeds when testing the initial borrow or withdrawal.
  function step(s: PoolState, action: PoolAction, amount: bigint, full = false) {
    const other = s === c ? d : c
    const account = accountData([s.reserve, other.reserve], s.modern)
    s.others = [other.reserve]
    s.available = account.collateral * account.ltv / 10000n - account.debt
    const leg = planPool(s, { action, amount, full })
    if (leg.error || !leg.next || !leg.steps.length) throw Error(leg.error || 'Pool operation unavailable.')
    const { sharesReceived, sharesSpent, assetsReceived, borrow, debtAfter, repayAll } = leg
    const delta = sharesReceived ?? sharesSpent ?? 0n
    const redeemable = s === c ? (sharesReceived ? leg.next.supplied - s.reserve.supplied : leg.next.supplied) : undefined
    legs.push({ sharesReceived, sharesSpent, assetsReceived, borrow, debtAfter: borrow ? debtAfter : undefined, repayAll, redeemable })
    if (s === c) {
      const change = sharesReceived ? delta : -delta
      s.totalScaledSupply += change
      s.scaledSupply += change
      s.liquidity += sharesReceived ? amount : -amount
      if (sharesReceived) loss(amount, redeemable!)
      else loss(s.reserve.supplied - leg.next.supplied, amount)
    }
    s.reserve = { ...s.reserve, ...leg.next }
    return leg.health!
  }
  const before = position()
  // Hold the original interest ceiling across approvals. Buffer only the old
  // principal, independently of the rounding of the new mint or repayment.
  const interest = oldDebtLimit - before.debt
  if (interest < 0n) throw Error('Debt exceeds the confirmed budget.')
  const cv = (n: bigint) => n * c.reserve.price * d.reserve.unit
  const dv = (n: bigint) => n * d.reserve.price * c.reserve.unit
  let paid = 0n, returned = 0n, costBps: bigint
  if (open) {
    if (seed) step(c, 'supply', seed)
    if (!c.reserve.collateral) throw Error('Supply WETH as enabled collateral before borrowing.')
    step(d, 'borrow', principal)
    const interim = position(d.reserve.debt + interest)
    if (interim.ltv * 10000n > c.reserve.ltv * WAD) throw Error('Exceeds available borrowing power with interest.')
    interimHealth = interim.health
    const added = d.reserve.debt - before.debt
    loss(added, principal)
    c.wallet = quote.minimum
    step(c, 'supply', quote.minimum)
    const net = c.reserve.supplied - before.collateral - seed
    costBps = oracleCost(dv(added), cv(net + quote.output - quote.minimum))
    oracleCost(dv(added), cv(net))
    legs.push({ assetsReceived: net })
  } else {
    if (!before.debt || !before.collateral || sell >= before.collateral) throw Error('A WETH position with USDC debt and sufficient collateral is required.')
    paid = min(repayCap, before.debt)
    d.wallet = repayCap
    if (atomic) {
      step(c, 'withdraw', sell)
      interimHealth = position(oldDebtLimit).health
    }
    step(d, 'repay', repayCap, exit)
    if (!atomic) step(c, 'withdraw', sell)
    const reduced = before.debt - d.reserve.debt
    loss(paid, reduced)
    const spent = before.collateral - c.reserve.supplied
    const input = cv(spent > sell ? spent : sell)
    costBps = oracleCost(input, dv(quote.output - paid + reduced))
    oracleCost(input, dv(quote.minimum - paid + reduced))
    legs.push({ assetsReceived: quote.minimum - paid + reduced })
    if (exit) {
      if (before.debt > repayCap || repayCap > debtLimit(before.debt)) throw Error('Debt exceeds the confirmed budget.')
      returned = c.reserve.supplied
      step(c, 'withdraw', returned, true)
      legs.push({ redeemable: returned })
    }
  }
  const buffer = exit ? 0n : open ? interest : interest - (min(repayCap, oldDebtLimit) - paid)
  const worst = position(d.reserve.debt + buffer)
  if (!atomic) interimHealth = worst.health
  if (interimHealth < WAD) throw Error('Intermediate health factor below 1.0 with interest.')
  if (direction === 'partial' && worst.ltv >= before.ltv) throw Error('This sale would not reduce LTV. Repay more or sell less.')
  return { before, worst, interimHealth, legs, paid, returned, costBps, roundingBps, warnings: [...warnings] }
}
