import { getChainAddresses, type MarketId } from '@morpho-org/blue-sdk'
import { blueAbi, fetchAccrualPosition, getAuthorizationTypedData } from '@morpho-org/blue-sdk-viem'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { isHex, parseUnits, type Address, type Hex } from 'viem'
import { useConfig, usePublicClient, useReadContracts } from 'wagmi'
import { readContracts, signTypedData } from 'wagmi/actions'
import { buildSwapDeleveragePlan, buildSwapLeveragePlan, type SwapPlan, type SwapSellQuote } from '../../../sdk/morphoSwapLeverage.js'
import { useMarketDetail } from '@/lib/blue/useMarketDetail'
import { encodeBundlerExecutionRequest, type BundlerExecutionAction } from '@/lib/leverage/depositFunding'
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

  const quote = useQuery({
    queryKey: ['velora', 'sell', quoteRequest && { ...quoteRequest, amount: quoteRequest.amount.toString() }],
    queryFn: ({ signal }) => fetchSellQuote({ ...quoteRequest!, signal }),
    enabled: enabled && !!quoteRequest,
    refetchInterval: 20_000,
    retry: 1,
  })

  const nonce = auth.data?.[0]?.result as bigint | undefined
  const isAuthorized = auth.data?.[1]?.result as boolean | undefined

  function build(swap: SwapSellQuote, authorizationNonce: bigint, alreadyAuthorized: boolean, current = position): SwapPlan {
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
    if (sellCollateral == null) throw new Error('Invalid amount')
    return buildSwapDeleveragePlan({
      ...common, collateralAssets: sellCollateral, swap,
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

  function buildSteps(): TxStep[] {
    if (!user || !market || !quoteRequest || !addresses || !generalAdapter1) return []
    const steps: TxStep[] = []
    if (leverage && walletAssets && walletAssets > 0n) {
      steps.push({ kind: 'approve', label: `Approve ${loan?.symbol ?? 'loan token'} to GeneralAdapter1`, token: market.params.loanToken, spender: generalAdapter1, amount: walletAssets })
    }
    steps.push({
      kind: 'task',
      label: 'Requote swap and sign Morpho authorization',
      run: async () => {
        // Fresh quote and nonce right before signing so calldata and authorization match current state.
        const [swap, [freshNonce, freshAuthorized], freshPosition] = await Promise.all([
          fetchSellQuote(quoteRequest),
          readContracts(config, {
            allowFailure: false,
            contracts: [
              { chainId, address: addresses.morpho, abi: blueAbi, functionName: 'nonce', args: [user] },
              { chainId, address: addresses.morpho, abi: blueAbi, functionName: 'isAuthorized', args: [user, generalAdapter1] },
            ],
          }),
          fetchAccrualPosition(user, marketId as MarketId, client!, { chainId }),
        ])
        // Rebuild against the fresh position so health checks use current debt, collateral and oracle price.
        const fresh = build(swap, freshNonce as bigint, freshAuthorized as boolean, freshPosition.accrueInterest(BigInt(Math.floor(Date.now() / 1000))))
        const actions = fresh.actions as BundlerExecutionAction[]
        for (const action of actions) {
          if ('type' in action && action.type === 'morphoSetAuthorizationWithSig' && action.args[1] == null) {
            action.args[1] = await signTypedData(config, { account: user, ...getAuthorizationTypedData(action.args[0], chainId) })
          }
        }
        const { request } = encodeBundlerExecutionRequest({ chainId, from: user as Address, actions })
        return [{ kind: 'raw', label: 'Send Bundler3 transaction', to: request.to, data: request.data, value: BigInt(request.value) }]
      },
    })
    return steps
  }

  return {
    detail,
    marketId: marketId as MarketId,
    quote: quote.data,
    quoteError: quote.error?.message ?? '',
    quoting: quote.isFetching,
    plan,
    paraswapAdapter,
    swapAmount,
    buildSteps,
  }
}
