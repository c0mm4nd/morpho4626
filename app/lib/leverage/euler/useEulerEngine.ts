import { parseUnits, type Address } from 'viem'
import { useAccount, usePublicClient } from 'wagmi'
import { useLiveQuote } from '../../tx/guarded'
import { leverageSteps } from '../executor'
import { parseRiskLimits } from '../risk'
import { useDebounced, type LeverageForm } from '../useLeverageEngine'
import { OperatorError, revokeOperator } from './operators'
import { buildEuler } from './plan'
import { verifyEuler } from './receipt'
import type { Request } from './route'

function amount(value: string, decimals: number) {
  if (!/^\d*\.?\d+$/.test(value) || (value.split('.')[1]?.length ?? 0) > decimals) {
    throw new Error(`Enter an amount with at most ${decimals} decimal places.`)
  }
  return parseUnits(value, decimals)
}

export function eulerRequest(user: Address, form: LeverageForm): Request {
  const open = form.mode === 'deposit', partial = !open && !form.withdrawAll
  if (!/^\d+$/.test(form.subId) || !/^\d+$/.test(form.deadlineMinutes)) throw new Error('Use whole numbers for account and deadline.')
  if (form.maxLtvAfter) amount(form.maxLtvAfter, 16)
  if (form.minHealthAfter) amount(form.minHealthAfter, 18)
  return {
    user, direction: open ? 'open' : partial ? 'partial' : 'exit',
    subId: Number(form.subId), minutes: Number(form.deadlineMinutes), limits: parseRiskLimits(form),
    seed: open ? amount(form.walletAssets, 18) : 0n, principal: open ? amount(form.finalBorrow, 6) : 0n,
    sell: partial ? amount(form.withdrawCollateral, 18) : 0n, repayCap: partial ? amount(form.repayAssets, 6) : 0n,
  }
}

export function useEulerEngine(active: boolean, values: LeverageForm) {
  const { address } = useAccount()
  const client = usePublicClient({ chainId: 1 })
  const form = useDebounced(values)
  const complete = form.mode === 'deposit' ? form.walletAssets && form.finalBorrow
    : form.withdrawAll || (form.repayAssets && form.withdrawCollateral)
  const enabled = active && !!address && !!client && !!complete
  const query = useLiveQuote(['leverage', 'euler', address, form], enabled, () =>
    buildEuler(client!, eulerRequest(address!, form)))
  const pending = form !== values || query.pending
  const plan = enabled && !pending && !query.blocked ? query.data : undefined
  function buildSteps(accepted?: bigint) {
    if (!plan || !client || !address) return []
    const req = eulerRequest(address, form)
    return leverageSteps({
      protocol: 'euler', plan, rebuild: base => buildEuler(client, req, base), verify: receipt => verifyEuler(client, plan, receipt),
    }, accepted)
  }
  const blocked = enabled && !pending && query.error instanceof OperatorError ? query.error : undefined
  const revocations = blocked && client ? blocked.operators.map(operator => revokeOperator(client, blocked.account, operator)) : []
  return { plan, revocations, pending, account: address, error: pending ? '' : query.blocked ?? '', buildSteps, retry: query.retry }
}
