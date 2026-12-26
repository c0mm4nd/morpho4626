import { getChainAddresses, type MarketId } from '@morpho-org/blue-sdk'
import { blueBorrow } from '../blue/marketActions'
import { healthAccepted } from '../tx/health'
import { checkOutcomes } from '../tx/outcomes'
import { accrualTimestamp } from '@/lib/blue/accrual'
import { blueAbi, fetchAccrualPosition, getAuthorizationTypedData } from '@morpho-org/blue-sdk-viem'
import { useOnline } from '@/hooks/use-online'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { isHex, parseUnits, type Address, type Hex } from 'viem'
import { useConfig, usePublicClient, useReadContracts } from 'wagmi'
import { readContracts, signTypedData } from 'wagmi/actions'
import { buildSwapDeleveragePlan, buildSwapLeveragePlan, type SwapPlan, type SwapSellQuote } from '../../../sdk/morphoSwapLeverage.js'
import { useMarketDetail } from '@/lib/blue/useMarketDetail'
import { encodeBundlerExecutionRequest, type BundlerExecutionAction } from '@/lib/leverage/depositFunding'
import { checkFreshLeverageRisk, leverageRiskError } from '../leverage/risk'
import type { LeverageForm } from '@/lib/leverage/useLeverageEngine'
import type { TxStep } from '@/lib/tx/useTxFlow'
import { fetchSellQuote } from './velora'

const parse = (value: string, decimals: number | undefined) => {
  if (!value.trim() || decimals == null) return 0n
  try {
    return parseUnits(value.trim(), decimals)
  } catch {
    return null
  }
}
const bps = (value: string, fallback: bigint) => (/^\d+$/.test(value.trim()) ? BigInt(value.trim()) : fallback)

/** Leverage / deleverage any Blue market by swapping between loan and collateral token through Velora. */
export function useSwapEngine(chainId: number, form: LeverageForm, enabled: boolean) {
  const config = useConfig()
  const client = usePublicClient({ chainId })
  const marketId = (isHex(form.marketId) && form.marketId.length === 66 ? form.marketId : '0x') as Hex
  const detail = useMarketDetail(chainId, marketId)
  const { user, market, position, loan, collateral } = detail
  const addresses = (() => {
    try {
      return getChainAddresses(chainId)
    } catch {
      return undefined
    }
  })()
  const paraswapAdapter = addresses?.bundler3.paraswapAdapter
  const generalAdapter1 = addresses?.bundler3.generalAdapter1

  const auth = useReadContracts({
    contracts: user && addresses ? [
      { chainId, address: addresses.morpho, abi: blueAbi, functionName: 'nonce', args: [user] },
      { chainId, address: addresses.morpho, abi: blueAbi, functionName: 'isAuthorized', args: [user, addresses.bundler3.generalAdapter1] },
    ] : [],
    query: { enabled: enabled && !!user && !!addresses },
  })

  const walletAssets = parse(form.walletAssets, loan?.decimals)
  const flashAssets = parse(form.flashAssets, loan?.decimals)
  const sellCollateral = form.withdrawAll ? position?.collateral ?? 0n : parse(form.withdrawCollateral, collateral?.decimals)
  const slippage = Number(bps(form.swapSlippageBps, 50n))
  const leverage = form.mode === 'deposit'
  const swapAmount = leverage ? (walletAssets ?? 0n) + (flashAssets ?? 0n) : sellCollateral ?? 0n

  const quoteRequest = market && loan && collateral && paraswapAdapter && swapAmount > 0n ? {
    chainId,
    srcToken: leverage ? market.params.loanToken : market.params.collateralToken,
    srcDecimals: leverage ? loan.decimals : collateral.decimals,
    dstToken: leverage ? market.params.collateralToken : market.params.loanToken,
    dstDecimals: leverage ? collateral.decimals : loan.decimals,
    amount: swapAmount,
    slippageBps: slippage,
    paraswapAdapter,
  } : null

  const online = useOnline()
  const quote = useQuery({
    queryKey: ['velora', 'sell', quoteRequest && { ...quoteRequest, amount: quoteRequest.amount.toString() }],
    queryFn: ({ signal }) => fetchSellQuote({ ...quoteRequest!, signal }),
    enabled: enabled && !!quoteRequest,
    refetchInterval: 20_000,
    retry: 1,
  })

  const nonce = auth.data?.[0]?.result as bigint | undefined
  const isAuthorized = auth.data?.[1]?.result as boolean | undefined

  function build(swap: SwapSellQuote, authorizationNonce: bigint, alreadyAuthorized: boolean, current = position, collateralToSell = sellCollateral): SwapPlan {
    if (!user || !market || !current) throw new Error('Connect a wallet to build the bundle.')
    const common = {
      chainId,
      account: user,
      marketParams: market.params,
      position: current,
      authorizationNonce,
      authorizationDeadline: BigInt(Math.floor(Date.now() / 1000) + 60 * Number(bps(form.deadlineMinutes, 30n))),
      autoRevoke: form.autoRevoke,
      skipInitialAuthorization: alreadyAuthorized,
    }
    if (leverage) {
      if (walletAssets == null || flashAssets == null) throw new Error('Invalid amount')
      if (walletAssets > (detail.loanBalance ?? 0n)) throw new Error('Wallet input exceeds your balance.')
      return buildSwapLeveragePlan({ ...common, walletAssets, flashAssets, swap, borrowSlippageBps: bps(form.depositSlippageBps, 30n) })
    }
    if (collateralToSell == null) throw new Error('Invalid amount')
    return buildSwapDeleveragePlan({
      ...common, collateralAssets: collateralToSell, swap,
      flashBufferBps: bps(form.flashBufferBps, 30n), repaySlippageBps: bps(form.redeemSlippageBps, 30n),
    })
  }

  const plan = useMemo(() => {
    if (!enabled || !quote.data || nonce == null || isAuthorized == null) return { result: null, error: '' }
    try {
      return { result: build(quote.data, nonce, isAuthorized), error: '' }
    } catch (error) {
      return { result: null, error: error instanceof Error ? error.message : String(error) }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, quote.data, nonce, isAuthorized, position, form])

  // Both swap plans size the collateral supplied or the debt repaid from minDstAmount.
  const riskError = leverageRiskError(plan.result?.finalPosition, form)

  function buildSteps(accepted?: bigint): TxStep[] {
    const health = plan.result?.finalPosition.healthFactor
    if (riskError || health == null || !healthAccepted(health, accepted)) return []
    if (!user || !market || !quoteRequest || !addresses || !generalAdapter1) return []
    const checkBundle = (current: NonNullable<typeof position>, fresh: SwapPlan) => {
      checkFreshLeverageRisk(health, fresh.finalPosition, form)
      if (!leverage) return
      if (!position || !plan.result) throw new Error('Review the new borrow preview.')
      checkOutcomes(blueBorrow(position, plan.result.flashAssets, plan.result.finalPosition.borrowAssets),
        blueBorrow(current, fresh.flashAssets, fresh.finalPosition.borrowAssets))
    }
    const approve: TxStep[] = leverage && walletAssets && walletAssets > 0n
      ? [{ kind: 'approve', label: `Approve ${loan?.symbol ?? 'loan token'} to GeneralAdapter1`, token: market.params.loanToken, spender: generalAdapter1, amount: walletAssets }]
      : []
    // Nothing reaches the wallet (not even the approval) before a bundle built from a fresh position and a
    // fresh quote validates; the signing step requotes and rebuilds once more right before signing.
    const sign: TxStep = {
      kind: 'task',
      label: 'Requote swap and sign Morpho authorization',
      wallet: true,
      run: async () => {
        // Fresh position, nonce and quote right before signing so calldata and authorization match current state.
        const [rawPosition, [freshNonce, freshAuthorized]] = await Promise.all([
          fetchAccrualPosition(user, marketId as MarketId, client!, { chainId }),
          readContracts(config, {
            allowFailure: false,
            contracts: [
              { chainId, address: addresses.morpho, abi: blueAbi, functionName: 'nonce', args: [user] },
              { chainId, address: addresses.morpho, abi: blueAbi, functionName: 'isAuthorized', args: [user, generalAdapter1] },
            ],
          }),
        ])
        const freshPosition = rawPosition.accrueInterest(accrualTimestamp(rawPosition.market.lastUpdate))
        const fullExit = !leverage && form.withdrawAll
        // A full exit sells the collateral that exists now, not the amount shown in the earlier preview.
        const swap = await fetchSellQuote(fullExit ? { ...quoteRequest, amount: freshPosition.collateral } : quoteRequest)
        const fresh = build(swap, freshNonce as bigint, freshAuthorized as boolean, freshPosition, fullExit ? freshPosition.collateral : undefined)
        checkBundle(freshPosition, fresh)
        if (fullExit && (fresh.finalPosition.collateral !== 0n || fresh.finalPosition.borrowShares !== 0n)) {
          throw new Error('The position changed and this exit would not close it fully; review the preview and retry.')
        }
        const actions = fresh.actions as BundlerExecutionAction[]
        for (const action of actions) {
          if ('type' in action && action.type === 'morphoSetAuthorizationWithSig' && action.args[1] == null) {
            action.args[1] = await signTypedData(config, { account: user, ...getAuthorizationTypedData(action.args[0], chainId) })
          }
        }
        const { request } = encodeBundlerExecutionRequest({ chainId, from: user as Address, actions })
        return [{ kind: 'raw', label: 'Send Bundler3 transaction', to: request.to, data: request.data, value: BigInt(request.value) }]
      },
    }
    return [{
      kind: 'task',
      label: 'Requote and check the bundle',
      run: async () => {
        const raw = await fetchAccrualPosition(user, marketId as MarketId, client!, { chainId })
        const freshPosition = raw.accrueInterest(accrualTimestamp(raw.market.lastUpdate))
        const fullExit = !leverage && form.withdrawAll
        const swap = await fetchSellQuote(fullExit ? { ...quoteRequest, amount: freshPosition.collateral } : quoteRequest)
        checkBundle(freshPosition, build(swap, nonce ?? 0n, isAuthorized ?? false, freshPosition, fullExit ? freshPosition.collateral : undefined))
        return [...approve, sign]
      },
    }]
  }

  return {
    detail,
    marketId: marketId as MarketId,
    quote: quote.data,
    quoteError: quote.error?.message ?? '',
    // Paused (offline) counts as quoting: the shown quote cannot be refreshed and must not be acted on.
    quoting: quote.isFetching || quote.fetchStatus === 'paused' || quote.isRefetchError || !online,
    quoteFetching: quote.isFetching,
    plan,
    riskError,
    paraswapAdapter,
    swapAmount,
    buildSteps,
  }
}
