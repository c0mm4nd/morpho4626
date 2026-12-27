import { type Address } from 'viem'
import { useAccount, usePublicClient } from 'wagmi'
import { useLiveQuote } from '../../tx/guarded'
import { leverageSteps } from '../executor'
import { tradeRequest } from '../tradeRequest'
import { useDebounced, type LeverageForm } from '../useLeverageEngine'
import { OperatorError, revokeOperator } from './operators'
import { buildEuler } from './plan'
import { verifyEuler } from './receipt'
import type { Request } from './route'

export function eulerRequest(user: Address, form: LeverageForm): Request {
  if (!/^\d+$/.test(form.subId)) throw new Error('Use a whole number for the account.')
  return { ...tradeRequest(user, form), subId: Number(form.subId) }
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
