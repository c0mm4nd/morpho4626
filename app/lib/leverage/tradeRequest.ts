import { parseUnits, type Address } from 'viem'
import { parseRiskLimits } from './risk'
import type { LeverageForm } from './useLeverageEngine'

function amount(value: string, decimals: number) {
  if (!/^\d*\.?\d+$/.test(value) || (value.split('.')[1]?.length ?? 0) > decimals) {
    throw new Error(`Enter an amount with at most ${decimals} decimal places.`)
  }
  return parseUnits(value, decimals)
}

export function tradeRequest(user: Address, form: LeverageForm) {
  const open = form.mode === 'deposit', partial = !open && !form.withdrawAll
  if (!/^\d+$/.test(form.deadlineMinutes)) throw new Error('Use whole minutes for the deadline.')
  if (form.maxLtvAfter) amount(form.maxLtvAfter, 16)
  if (form.minHealthAfter) amount(form.minHealthAfter, 18)
  return {
    user, direction: open ? 'open' : partial ? 'partial' : 'exit',
    minutes: Number(form.deadlineMinutes), limits: parseRiskLimits(form),
    seed: open ? amount(form.walletAssets, 18) : 0n, principal: open ? amount(form.finalBorrow, 6) : 0n,
    sell: partial ? amount(form.withdrawCollateral, 18) : 0n, repayCap: partial ? amount(form.repayAssets, 6) : 0n,
  } as const
}
