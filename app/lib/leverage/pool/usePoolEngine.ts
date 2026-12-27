import type { LeverageWallet } from '../useLeverageWallet'
import { useAccount, usePublicClient } from 'wagmi'
import { useLiveQuote } from '../../tx/guarded'
import type { Provider } from '../../tx/atomic'
import { leverageSteps } from '../executor'
import { tradeRequest } from '../tradeRequest'
import { useDebounced, type LeverageForm } from '../useLeverageEngine'
import { buildPool } from './plan'
import { verifyPool } from './receipt'
import type { PoolRequest, Protocol } from './route'

export function usePoolEngine(protocol: Protocol | undefined, values: LeverageForm, wallet: LeverageWallet) {
  const { address, connector } = useAccount()
  const client = usePublicClient({ chainId: 1 })
  const form = useDebounced(values)
  const provider = async () => await connector!.getProvider() as Provider
  const { atomic, partialOnly } = wallet.routes
  const flash = protocol === 'aave' && partialOnly
  const unsupported = !atomic && (!flash || form.mode === 'deposit' || form.withdrawAll)
  const complete = form.mode === 'deposit' ? form.walletAssets && form.finalBorrow
    : form.withdrawAll || (form.repayAssets && form.withdrawCollateral)
  function request(): PoolRequest {
    if (!/^\d+$/.test(form.swapSlippageBps)) throw Error('Use whole basis points for slippage.')
    return { ...tradeRequest(address!, form), protocol: protocol!, atomic, slippageBps: BigInt(form.swapSlippageBps) }
  }
  const enabled = !!protocol && !!address && !!client && !!complete && !unsupported
  const query = useLiveQuote(['leverage', 'pool', protocol, address, connector?.uid, atomic, form], enabled,
    () => buildPool(client!, request()))
  const pending = form !== values || query.pending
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
    : query.blocked ?? ''
  const retry = async () => {
    await wallet.retry()
    if (enabled) await query.retry()
  }
  return { plan, pending, flash, account: address, error: pending ? '' : error, buildSteps, retry }
}
