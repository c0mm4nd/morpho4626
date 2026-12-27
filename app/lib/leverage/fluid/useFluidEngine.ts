import { useQuery } from '@tanstack/react-query'
import { useAccount, usePublicClient } from 'wagmi'
import { fluidNfts } from '../../lending/fluid'
import { atomicDisabled, atomicWallet, type Provider } from '../../tx/atomic'
import { useLiveQuote } from '../../tx/guarded'
import { leverageSteps } from '../executor'
import { tradeRequest } from '../tradeRequest'
import { useDebounced, type LeverageForm } from '../useLeverageEngine'
import { buildFluid } from './plan'
import { verifyFluid } from './receipt'
import { vault, type FluidRequest } from './route'

export function useFluidEngine(active: boolean, values: LeverageForm) {
  const { address, connector } = useAccount()
  const client = usePublicClient({ chainId: 1 })
  const form = useDebounced(values)
  const provider = async () => await connector!.getProvider() as Provider
  const connected = active && !!address && !!connector && !!client
  const capability = useQuery({
    queryKey: ['wallet_getCapabilities', address, connector?.uid, 1],
    queryFn: async () => atomicWallet(await provider(), address!, 1, connector!.id),
    enabled: connected, retry: false,
  })
  const disabled = atomicDisabled(connector?.id)
  const atomic = !disabled && capability.data === true
  const nfts = useLiveQuote(['fluid-leverage-nfts', address, vault], connected && atomic,
    () => fluidNfts(client!, 1, address!, vault))
  const ids = nfts.data?.map(String) ?? []
  const complete = form.mode === 'deposit' ? form.finalBorrow : form.withdrawAll || (form.repayAssets && form.withdrawCollateral)
  function request(): FluidRequest {
    if (!/^\d+$/.test(form.swapSlippageBps)) throw Error('Use whole basis points for slippage.')
    return { ...tradeRequest(address!, { ...form, walletAssets: '0' }), nft: BigInt(form.nftId), slippageBps: BigInt(form.swapSlippageBps) }
  }
  const enabled = connected && atomic && !nfts.blocked && ids.includes(form.nftId) && !!complete
  const quote = useLiveQuote(['leverage', 'fluid', address, connector?.uid, form], enabled, () => buildFluid(client!, request()))
  const pending = form !== values || quote.pending || nfts.pending || (connected && capability.isPending)
  const plan = enabled && !pending && !quote.blocked ? quote.data : undefined
  const error = !connected || pending ? '' : !atomic ? 'Fluid leverage requires a wallet with atomic calls already enabled.'
    : nfts.blocked ?? (!ids.length ? 'No T1 #14 NFT found. Add collateral in Markets first.'
      : !ids.includes(form.nftId) ? 'Select an NFT owned by this wallet.' : quote.blocked ?? '')
  function buildSteps(accepted?: bigint) {
    if (!plan || !client || !connector) return []
    const req = request()
    return leverageSteps({ protocol: 'fluid', plan, provider, walletId: connector.id,
      rebuild: base => buildFluid(client, req, base), verify: receipt => verifyFluid(client, plan, receipt),
    }, accepted)
  }
  async function retry() {
    await capability.refetch()
    if (connected && atomic) await nfts.retry()
    if (enabled) await quote.retry()
  }
  return { plan, ids, pending, account: address, atomic, disabled, error, buildSteps, retry }
}
