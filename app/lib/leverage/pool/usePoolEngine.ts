import { useQuery } from '@tanstack/react-query'
import { useAccount, usePublicClient } from 'wagmi'
import { useLiveQuote } from '../../tx/guarded'
import { atomicDisabled, atomicWallet, type Provider } from '../../tx/atomic'
import { leverageSteps } from '../executor'
import { tradeRequest } from '../tradeRequest'
import { useDebounced, type LeverageForm } from '../useLeverageEngine'
import { buildPool } from './plan'
import { verifyPool } from './receipt'
import type { PoolRequest, Protocol } from './route'

export function usePoolEngine(protocol: Protocol | undefined, values: LeverageForm) {
  const { address, connector } = useAccount()
  const client = usePublicClient({ chainId: 1 })
  const form = useDebounced(values)
  const provider = async () => await connector!.getProvider() as Provider
  const capability = useQuery({
    queryKey: ['wallet_getCapabilities', address, connector?.uid, 1],
    queryFn: async () => atomicWallet(await provider(), address!, 1, connector!.id),
    enabled: !!protocol && !!address && !!connector, retry: false,
  })
  const disabled = atomicDisabled(connector?.id)
  const atomic = !disabled && capability.data === true
  const flash = !!address && !!protocol && capability.isSuccess && !atomic
  const unsupported = flash && (protocol === 'spark' || form.mode === 'deposit' || form.withdrawAll)
  const complete = form.mode === 'deposit' ? form.walletAssets && form.finalBorrow
    : form.withdrawAll || (form.repayAssets && form.withdrawCollateral)
  function request(): PoolRequest {
    if (!/^\d+$/.test(form.swapSlippageBps)) throw Error('Use whole basis points for slippage.')
    return { ...tradeRequest(address!, form), protocol: protocol!, atomic, slippageBps: BigInt(form.swapSlippageBps) }
  }
  const enabled = !!protocol && !!address && !!client && !!complete && capability.isSuccess && !unsupported
  const query = useLiveQuote(['leverage', 'pool', protocol, address, connector?.uid, atomic, form], enabled,
    () => buildPool(client!, request()))
  const pending = form !== values || query.pending || (!!address && capability.isPending)
  const plan = enabled && !pending && !query.blocked ? query.data : undefined
  function buildSteps(accepted?: bigint) {
    if (!plan || !client || !connector) return []
    const req = request()
    return leverageSteps({ protocol: 'pool', plan, provider, walletId: connector.id,
      rebuild: base => buildPool(client, req, base), verify: receipt => verifyPool(client, plan, receipt),
    }, accepted)
  }
  const error = unsupported ? protocol === 'spark'
    ? 'SparkLend needs an atomic wallet. The verified migration adapter is bound to Aave Core.'
    : 'This wallet supports Aave partial deleverage only. Opening and full exit require an atomic wallet.'
    : capability.error?.message ?? query.blocked ?? ''
  const retry = async () => {
    await capability.refetch()
    if (enabled) await query.retry()
  }
  return { plan, pending, flash, disabled, account: address, error: pending ? '' : error, buildSteps, retry }
}
