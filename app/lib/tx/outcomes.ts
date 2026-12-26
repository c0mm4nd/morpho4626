import { WAD, WARNING } from '../pool/math'

// Integer floors on the permitted loss keep even a one-unit excess out of bounds.
export const lossBudget = (value: bigint, bps = 1n) => value * bps / 10_000n
export const minimumOut = (value: bigint) => value - lossBudget(value)
export const maximumIn = (value: bigint) => value + lossBudget(value)
export const debtLimit = (value: bigint) => value + lossBudget(value, 10n)

// Only pass a projected debt computed locally from the protocol's share/index
// math. A simulated balance (Euler) must be checked against the expected sum.
export function borrowOutcome(existing: bigint, principal: bigint, projected = existing + principal, fees = 0n, feeBps = 0) {
  return { existing, principal, fees, feeBps, rounding: projected - existing - principal - fees }
}

export type Outcomes = {
  borrow?: ReturnType<typeof borrowOutcome>
  sharesReceived?: bigint
  sharesSpent?: bigint
  redeemable?: bigint
  assetsReceived?: bigint
  scaledPrincipal?: bigint
  debtAfter?: bigint
  repayAll?: bigint
  health?: bigint
}

export function checkOutcomes(confirmed: Outcomes, fresh: Outcomes) {
  const worse = (before: bigint | undefined, after: bigint | undefined, limit: (n: bigint) => bigint, lower = false) =>
    before != null && (after == null || (lower ? after < limit(before) : after > limit(before)))
  if (worse(confirmed.sharesReceived, fresh.sharesReceived, minimumOut, true) ||
      worse(confirmed.sharesSpent, fresh.sharesSpent, maximumIn)) {
    throw new Error('Share amount worsened by more than 1 bp. Review the new preview.')
  }
  if (worse(confirmed.redeemable, fresh.redeemable, minimumOut, true) ||
      worse(confirmed.assetsReceived, fresh.assetsReceived, minimumOut, true)) {
    throw new Error('Asset proceeds fell by more than 1 bp. Review the new preview.')
  }
  // Index accrual does not mint debt shares. A new loan cannot consume the interest buffer.
  if (worse(confirmed.scaledPrincipal, fresh.scaledPrincipal, n => n)) {
    throw new Error('Debt principal increased. Review the new preview.')
  }
  const before = confirmed.borrow, after = fresh.borrow
  if (before || after) {
    if (!before || !after || after.principal !== before.principal ||
        confirmed.assetsReceived !== fresh.assetsReceived ||
        (after.principal !== fresh.assetsReceived && fresh.assetsReceived != null)) {
      throw new Error('New debt principal changed. Review the new preview.')
    }
    if (after.feeBps > before.feeBps || after.fees > before.fees) {
      throw new Error('Borrow fee increased. Review the new preview.')
    }
    // Index movement can change deterministic rounding by a base unit. Never
    // give an unexplained increase (even one unit) the interest allowance.
    if (confirmed.debtAfter == null || fresh.debtAfter == null ||
        fresh.debtAfter > after.existing + after.principal + after.fees + after.rounding) {
      throw new Error('Debt exceeds the projected principal, fees and rounding. Review the new preview.')
    }
  }
  if (before && worse(confirmed.debtAfter, fresh.debtAfter, n => n + lossBudget(before.existing, 10n)) ||
      worse(before?.existing ?? confirmed.debtAfter, after?.existing ?? fresh.debtAfter, debtLimit) ||
      worse(confirmed.repayAll, fresh.repayAll, debtLimit)) {
    throw new Error('Debt exceeded the 10 bps interest allowance. Review the new preview.')
  }
  if (confirmed.health != null && (fresh.health == null || fresh.health < WAD ||
      (confirmed.health >= WARNING && fresh.health < WARNING) || fresh.health < minimumOut(confirmed.health))) {
    throw new Error('Health factor crossed a risk threshold or fell by more than 1 bp. Review the new preview.')
  }
}
