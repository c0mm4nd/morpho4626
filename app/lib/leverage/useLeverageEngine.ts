import { getAuthorizationTypedData } from '@morpho-org/blue-sdk-viem'
import { blueBorrow } from '../blue/marketActions'
import { healthAccepted } from '../tx/health'
import { checkOutcomes } from '../tx/outcomes'
import { isFirstLoad } from '@/lib/query'
import { useOnline } from '@/hooks/use-online'
import { onlineManager, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { erc4626Abi, isAddress, isHex, maxUint256, zeroAddress, type Address, type Hex } from 'viem'
import { getChainAddresses } from '@morpho-org/blue-sdk'
import { useAccount, useConfig, usePublicClient, useReadContracts } from 'wagmi'
import { readContracts, signTypedData } from 'wagmi/actions'
import type { DepositFlashAssetKind, RedeemFlashAssetKind } from '../../../sdk/morphoBundlerOfficial.js'
import type { TxStep } from '@/lib/tx/useTxFlow'
import { loadCustomLitePsmRoutes } from './customRoutes'
import { encodeBundlerExecutionRequest, isMorphoAuthorizationAction, type BundlerExecutionAction } from './depositFunding'
import { buildBundleDraft } from './draft'
import { prepareBundle } from './prepareBundle'
import { previewDepositConstraints, satisfiesDepositRiskConstraints } from './risk'
import { getRedeemFlashLoanTargetAssets, readWithdrawShares, resolveDepositSizing, resolveRedeemSizing } from './sizing'
import { fetchBaseSnapshot, fetchMarketConfigById, fetchVaultSnapshot } from './snapshots'
import { resolveDepositStrategy } from './strategy'
import type { BuilderMode, VaultSnapshot } from './types'
import { assertAddress, parseBps, parseOptionalFactorWad, parseOptionalPercentWad, parseOptionalTokenAmount } from './utils'

export type LeverageRoute = 'vault' | 'swap'

export type LeverageForm = {
  mode: BuilderMode
  /** `vault`: ERC-4626 deposit/redeem (direct or LitePSM). `swap`: Velora swap between loan and collateral token. */
  route: LeverageRoute
  marketId: string
  swapSlippageBps: string
  // Leverage (deposit) inputs; amounts are decimal strings in token units.
  walletAssets: string
  finalDeposit: string
  finalBorrow: string
  flashAssets: string
  depositFlashKind: DepositFlashAssetKind
  depositSlippageBps: string
  maxLtvAfter: string
  minHealthAfter: string
  // Deleverage (redeem) inputs.
  repayAssets: string
  withdrawAll: boolean
  withdrawCollateral: string
  redeemFlashKind: RedeemFlashAssetKind
  flashBufferBps: string
  redeemSlippageBps: string
  // Shared.
  deadlineMinutes: string
  autoRevoke: boolean
}

export const defaultLeverageForm: LeverageForm = {
  mode: 'deposit',
  route: 'vault',
  marketId: '',
  swapSlippageBps: '50',
  walletAssets: '',
  finalDeposit: '',
  finalBorrow: '',
  flashAssets: '',
  depositFlashKind: 'loan-token',
  depositSlippageBps: '30',
  maxLtvAfter: '',
  minHealthAfter: '',
  repayAssets: '',
  withdrawAll: true,
  withdrawCollateral: '',
  redeemFlashKind: 'loan-token',
  flashBufferBps: '30',
  redeemSlippageBps: '30',
  deadlineMinutes: '30',
  autoRevoke: true,
}

function useDebounced<T>(value: T, delay = 350) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(id)
  }, [value, delay])
  return debounced
}

const attempt = <T,>(fn: () => T): { result: T | null; error: string } => {
  try {
    return { result: fn(), error: '' }
  } catch (error) {
    return { result: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Drives the ERC-4626 / LitePSM leverage engine from a form: market config → base snapshot → vault quotes →
 * sizing → strategy (auto flash adjustment / loops) → bundle draft, and builds the wallet steps to execute it.
 */
export function useLeverageEngine(chainId: number, form: LeverageForm) {
  const config = useConfig()
  const { address } = useAccount()
  const account = (address ?? zeroAddress) as Address
  const client = usePublicClient({ chainId })
  const customRoutes = useMemo(() => loadCustomLitePsmRoutes(), [])
  const debounced = useDebounced(form)
  const marketId = isHex(form.marketId) && form.marketId.length === 66 ? (form.marketId as Hex) : null

  const marketConfig = useQuery({
    queryKey: ['leverage', 'market-config', chainId, marketId],
    queryFn: () => fetchMarketConfigById({ client: client!, marketId: marketId!, chainId }),
    enabled: !!client && !!marketId,
    staleTime: Infinity,
  })
  const params = marketConfig.data?.marketParams

  const base = useQuery({
    queryKey: ['leverage', 'base', chainId, marketId, account],
    queryFn: () => fetchBaseSnapshot({ client: client!, account, marketId, marketParams: params!, chainId }),
    enabled: !!client && !!params,
    refetchInterval: 30_000,
  })
  // The exact GeneralAdapter1 approval is the first execution step, and prepareBundle re-checks the real
  // allowance right before signing, so previews treat the allowance as unlimited (balance still applies).
  // Morpho custodies every collateral share, so maxRedeem(Morpho) = 0 with a positive balance means the vault
  // cannot redeem synchronously (request-based / ERC-7540-style redemption), whatever previewRedeem quotes.
  const morphoAddress = (() => {
    try {
      return getChainAddresses(chainId).morpho
    } catch {
      return undefined
    }
  })()
  const redeemability = useReadContracts({
    contracts: params && morphoAddress ? [
      { chainId, address: params.collateralToken, abi: erc4626Abi, functionName: 'maxRedeem', args: [morphoAddress] },
      { chainId, address: params.collateralToken, abi: erc4626Abi, functionName: 'balanceOf', args: [morphoAddress] },
    ] : [],
    query: { enabled: !!params && !!morphoAddress && form.mode === 'redeem' },
  })
  // Fail closed: a direct (redeem-based) exit is only built once synchronous redemption is confirmed.
  const redeemCheck: 'pending' | 'error' | 'ok' | 'blocked' = (() => {
    if (form.mode !== 'redeem') return 'ok'
    // A refetch in flight or a failed refetch must not fall back to an earlier cached "ok".
    if (redeemability.isFetching || !redeemability.data) return redeemability.isError ? 'error' : 'pending'
    if (redeemability.isError) return 'error'
    const [max, held] = redeemability.data
    if (max?.status !== 'success' || held?.status !== 'success') return 'error'
    return max.result === 0n && (held.result as bigint) > 0n ? 'blocked' : 'ok'
  })()
  const syncRedeemBlocked = redeemCheck === 'blocked'

  const snapshot = useMemo(
    () => (base.data ? { ...base.data, walletLoanTokenAllowanceToAdapter: maxUint256 } : null),
    [base.data],
  )
  const vault = params?.collateralToken

  // Inputs the vault quotes depend on (debounced so typing does not spam RPC).
  const depositSizingInput = useMemo(() => {
    if (debounced.mode !== 'deposit' || !snapshot) return null
    return { walletAssets: debounced.walletAssets, flashAssets: debounced.flashAssets, totalDepositAssets: debounced.finalDeposit, finalBorrowAssets: debounced.finalBorrow }
  }, [debounced, snapshot])

  const vaultQuoteInputs = useMemo(() => {
    if (!snapshot) return null
    return attempt(() => ({
      shares: debounced.mode === 'redeem'
        ? readWithdrawShares({
          withdrawAllCollateral: debounced.withdrawAll,
          withdrawCollateralAssets: debounced.withdrawCollateral,
          collateralTokenDecimals: String(snapshot.collateralTokenDecimals),
          collateralFromSnapshot: snapshot.collateral,
        }) ?? 0n
        : 0n,
      wrappedFlashLoanTargetAssets: debounced.mode === 'redeem' && debounced.redeemFlashKind === 'vault-shares'
        ? getRedeemFlashLoanTargetAssets({ snapshot, repayAssets: debounced.repayAssets, flashBufferBps: debounced.flashBufferBps })
        : 0n,
      wrappedFlashLoanTargetShares: debounced.mode === 'deposit' && debounced.depositFlashKind === 'vault-shares'
        ? parseOptionalTokenAmount({ value: debounced.flashAssets, label: 'Flash loan shares', decimals: snapshot.collateralTokenDecimals }) ?? 0n
        : 0n,
    }))
  }, [debounced, snapshot])

  // First pass: route + previewDeposit for 0 to resolve the asset route; then requote with the sized deposit.
  const routeQuote = useQuery({
    queryKey: ['leverage', 'vault-route', chainId, vault, params?.loanToken],
    queryFn: () => fetchVaultSnapshot({ client: client!, vault: vault!, shares: 0n, assets: 0n, chainId, loanToken: params!.loanToken, customLitePsmRoutes: customRoutes }),
    enabled: !!client && !!vault && !!params,
    staleTime: 60_000,
  })

  // Sizing reads wrapped-flash quotes from the latest vault quote, which itself depends on the sizing;
  // keeping the previous quote lets the two converge exactly like the original builder did.
  const [lastQuote, setLastQuote] = useState<{ vault: string; quote: VaultSnapshot } | null>(null)
  const sizingQuote = lastQuote && lastQuote.vault === vault ? lastQuote.quote : routeQuote.data

  const depositSizing = useMemo(() => {
    const route = sizingQuote
    if (!depositSizingInput || !snapshot || !route) return { result: null, error: '' }
    if (!route.depositAssetRoute || route.assetDecimals == null) {
      return { result: null, error: route.asset ? `No deposit route from ${snapshot.loanTokenSymbol} into ${route.assetSymbol ?? route.asset}.` : 'Collateral is not an ERC-4626 vault.' }
    }
    return attempt(() => resolveDepositSizing({
      flashAssetKind: debounced.depositFlashKind,
      ...depositSizingInput,
      depositAssetRoute: route.depositAssetRoute!,
      snapshot,
      vaultSnapshot: route,
      loanTokenDecimals: snapshot.loanTokenDecimals,
      vaultAssetSymbol: route.assetSymbol ?? 'Vault asset',
    }))
  }, [depositSizingInput, snapshot, sizingQuote, debounced.depositFlashKind])

  const vaultQuote = useQuery({
    queryKey: ['leverage', 'vault-quote', chainId, vault, debounced.mode,
      vaultQuoteInputs?.result && Object.values(vaultQuoteInputs.result).map(String),
      depositSizing.result?.totalDepositAssets?.toString(), snapshot?.maxWrappedFlashLoanShares?.toString()],
    queryFn: () => fetchVaultSnapshot({
      client: client!, vault: vault!, chainId, loanToken: params!.loanToken, customLitePsmRoutes: customRoutes,
      shares: vaultQuoteInputs!.result!.shares,
      assets: debounced.mode === 'deposit' ? depositSizing.result?.totalDepositAssets ?? 0n : 0n,
      wrappedFlashLoanTargetAssets: vaultQuoteInputs!.result!.wrappedFlashLoanTargetAssets,
      wrappedFlashLoanTargetShares: vaultQuoteInputs!.result!.wrappedFlashLoanTargetShares,
      maxWrappedFlashLoanShares: snapshot?.maxWrappedFlashLoanShares,
    }),
    enabled: !!client && !!vault && !!params && !!vaultQuoteInputs?.result,
    placeholderData: (previous) => previous,
  })
  const vaultSnapshot = vaultQuote.data ?? null
  useEffect(() => {
    if (vaultQuote.data && vault) setLastQuote({ vault, quote: vaultQuote.data })
  }, [vaultQuote.data, vault])

  const strategy = useMemo(() => {
    if (debounced.mode !== 'deposit' || !address || !snapshot || !vault || !vaultSnapshot?.depositAssetRoute || !depositSizing.result) {
      return { result: null, error: '' }
    }
    return attempt(() => resolveDepositStrategy({
      chainId,
      account: address,
      snapshot,
      vault: assertAddress(vault),
      depositAssetRoute: vaultSnapshot.depositAssetRoute!,
      flashAssetKind: debounced.depositFlashKind,
      requestedSizing: depositSizing.result!,
      previewDepositShares: vaultSnapshot.previewDepositShares,
      depositSlippageBps: parseBps(debounced.depositSlippageBps),
      authorizationDeadline: 1n,
      autoRevoke: debounced.autoRevoke,
    }))
  }, [debounced, address, snapshot, vault, vaultSnapshot, depositSizing.result, chainId])

  const constraints = useMemo(() => {
    if (!strategy.result || !snapshot || !vaultSnapshot?.depositAssetRoute) return null
    return attempt(() => previewDepositConstraints(strategy.result!, snapshot, vaultSnapshot.depositAssetRoute!)).result
  }, [strategy.result, snapshot, vaultSnapshot])

  const redeemSizing = useMemo(() => resolveRedeemSizing({
    builderMode: debounced.mode,
    baseSnapshot: snapshot,
    vaultSnapshot,
    repayAssets: debounced.repayAssets,
    withdrawCollateralAssets: debounced.withdrawCollateral,
    flashBufferBps: debounced.flashBufferBps,
    redeemFlashAssetKind: debounced.redeemFlashKind,
    loanTokenDecimals: String(snapshot?.loanTokenDecimals ?? 18),
  }), [debounced, snapshot, vaultSnapshot])

  const activeSizing = strategy.result?.solvedSizing ?? depositSizing.result
  const draft = useMemo(() => buildBundleDraft({
    account: address ?? '',
    authorizationDeadlineMinutes: debounced.deadlineMinutes,
    autoRevoke: debounced.autoRevoke,
    baseSnapshot: snapshot,
    builderMode: debounced.mode,
    chainId,
    collateralToken: params?.collateralToken ?? '',
    collateralTokenDecimals: String(snapshot?.collateralTokenDecimals ?? 18),
    hasMorphoChain: true,
    depositSlippageBps: debounced.depositSlippageBps,
    activeDepositSizing: activeSizing,
    activeDepositStrategy: strategy.result,
    resolvedDepositSizing: depositSizing,
    resolvedDepositStrategy: strategy,
    irm: params?.irm ?? '',
    isCurrentChainSupported: true,
    loanToken: params?.loanToken ?? '',
    lltv: params?.lltv.toString() ?? '',
    morphoChainsError: '',
    oracle: params?.oracle ?? '',
    redeemFlashAssetKind: debounced.redeemFlashKind,
    redeemSlippageBps: debounced.redeemSlippageBps,
    redeemSizing,
    snapshotError: base.error ? base.error.message : '',
    vaultAddress: vault ?? '',
    vaultError: vaultQuote.error ? vaultQuote.error.message : '',
    vaultSnapshot,
    withdrawAllCollateral: debounced.withdrawAll,
    withdrawCollateralAssets: debounced.withdrawCollateral,
    now: Date.now(),
  }), [address, debounced, snapshot, chainId, params, activeSizing, strategy, depositSizing, redeemSizing, base.error, vault, vaultQuote.error, vaultSnapshot])

  const gatedDraft = useMemo(() => {
    if (redeemCheck === 'ok') return draft
    const error = redeemCheck === 'blocked'
      ? 'This vault does not allow synchronous redemption right now.'
      : redeemCheck === 'error' ? 'Could not verify that this vault can redeem synchronously.' : ''
    return { ...draft, plan: null, executionPreview: undefined, error }
  }, [draft, redeemCheck])

  const risk = useMemo(() => {
    const preview = draft.executionPreview
    if (preview?.kind !== 'deposit') return { ok: true, error: '' }
    const checked = attempt(() => {
      const limits = {
        maxLtvAfter: parseOptionalPercentWad(debounced.maxLtvAfter, 'Max LTV after'),
        minHealthAfter: parseOptionalFactorWad(debounced.minHealthAfter, 'Min health after'),
      }
      return satisfiesDepositRiskConstraints(preview.finalPosition, limits)
    })
    return { ok: checked.result !== false && !checked.error, error: checked.error || (checked.result === false ? 'Result violates your risk limits' : '') }
  }, [draft.executionPreview, debounced.maxLtvAfter, debounced.minHealthAfter])

  const online = useOnline()
  // A quote or snapshot paused while offline is neither fetching nor fresh: with placeholder data it would
  // price the new inputs with the old quote. Treat paused, placeholder and offline as stale.
  // A failed refetch keeps the cached data: that is just as stale as a paused one.
  const stale = !online || base.fetchStatus === 'paused' || vaultQuote.fetchStatus === 'paused' || vaultQuote.isPlaceholderData
    || base.isRefetchError || vaultQuote.isRefetchError
  const pending = form !== debounced || base.isFetching || vaultQuote.isFetching || redeemCheck === 'pending' || stale

  /**
   * Rebuild the plan from fresh on-chain state and quotes, and re-check redeemability and the user's risk
   * limits. Runs before the first wallet request (the ERC-20 approval) and again right before signing.
   */
  async function freshPlan({ health, checkAllowance = true, confirmed }: {
    health: bigint
    checkAllowance?: boolean
    confirmed?: { walletAssets: bigint; debt: ReturnType<typeof blueBorrow> }
  }) {
    if (!address || !params) throw new Error('Not ready')
    if (!onlineManager.isOnline()) throw new Error('You are offline; reconnect and retry.')
    if (form.mode === 'redeem' && morphoAddress) {
      const [maxRedeem, held] = await readContracts(config, {
        allowFailure: false,
        contracts: [
          { chainId, address: params.collateralToken, abi: erc4626Abi, functionName: 'maxRedeem', args: [morphoAddress] },
          { chainId, address: params.collateralToken, abi: erc4626Abi, functionName: 'balanceOf', args: [morphoAddress] },
        ],
      })
      if (maxRedeem === 0n && held > 0n) throw new Error('This vault does not allow synchronous redemption right now.')
    }
    const { plan, walletAssets, freshBaseSnapshot } = await prepareBundle({
      checkAllowance,
      publicClient: client!, account: address, chainId, marketIdInput: form.marketId,
      loanToken: params.loanToken, collateralToken: params.collateralToken, oracle: params.oracle, irm: params.irm,
      lltv: params.lltv.toString(), builderMode: form.mode, repayAssets: form.repayAssets, flashBufferBps: form.flashBufferBps,
      authorizationDeadlineMinutes: form.deadlineMinutes, withdrawAllCollateral: form.withdrawAll,
      withdrawCollateralAssets: form.withdrawCollateral, depositFlashAssetKind: form.depositFlashKind,
      depositFlashLoanAssets: form.flashAssets, vaultAddress: params.collateralToken, redeemFlashAssetKind: form.redeemFlashKind,
      customLitePsmRoutes: customRoutes, depositWalletAssets: form.walletAssets, depositFinalAmount: form.finalDeposit,
      depositFinalBorrowAmount: form.finalBorrow, redeemSlippageBps: form.redeemSlippageBps,
      depositSlippageBps: form.depositSlippageBps, autoRevoke: form.autoRevoke,
    })
    const finalPosition = 'summary' in plan ? plan.summary.finalPosition : plan.loop.finalPosition
    checkOutcomes({ health }, { health: finalPosition.healthFactor })
    // The user's own limits may be stricter than the shared health thresholds.
    if (form.mode === 'deposit' && 'summary' in plan && plan.summary.finalPosition) {
      const limits = {
        maxLtvAfter: parseOptionalPercentWad(form.maxLtvAfter, 'Max LTV after'),
        minHealthAfter: parseOptionalFactorWad(form.minHealthAfter, 'Min health after'),
      }
      if (!satisfiesDepositRiskConstraints(plan.summary.finalPosition, limits)) {
        throw new Error('Fresh state violates your risk limits; review the preview and retry.')
      }
    }
    if (form.mode === 'deposit') {
      if (!confirmed || !('summary' in plan) || walletAssets !== confirmed.walletAssets) {
        throw new Error('Deposit inputs changed. Review the new preview.')
      }
      // Use the actual sum of borrow calls. Final debt also includes share rounding.
      checkOutcomes(confirmed.debt, blueBorrow(freshBaseSnapshot, plan.summary.additionalBorrowAssets, plan.summary.finalBorrowAssets))
    }
    return { plan, walletAssets }
  }

  /**
   * Wallet steps. Nothing reaches the wallet before a plan rebuilt from fresh state passes the risk limits:
   * the first step does that rebuild and only then appends the exact approval (sized from the fresh plan,
   * not the preview) and the signing step, which rebuilds and re-checks once more right before signing.
   */
  const preview = gatedDraft.executionPreview
  const after = preview?.kind === 'deposit' ? preview.finalPosition : preview?.afterWithdrawPosition ?? undefined
  function buildSteps(accepted?: bigint): TxStep[] {
    const health = after?.healthFactor
    if (!address || !snapshot || !params || pending || !risk.ok || health == null || !healthAccepted(health, accepted)) return []
    // What the user is looking at when they click: every rebuild is held to these amounts.
    const summary = strategy.result?.solvedPlan.summary
    const confirmed = debounced.mode === 'deposit' && activeSizing && summary
      ? { walletAssets: activeSizing.walletAssets, debt: blueBorrow(snapshot, summary.additionalBorrowAssets, summary.finalBorrowAssets) }
      : undefined
    const sign: TxStep = {
      kind: 'task',
      label: 'Refresh state and sign Morpho authorization',
      wallet: true,
      run: async () => {
        const { plan } = await freshPlan({ health, confirmed })
        for (const action of plan.actions as BundlerExecutionAction[]) {
          if (!isMorphoAuthorizationAction(action) || action.type !== 'morphoSetAuthorizationWithSig' || action.args[1] != null) continue
          action.args[1] = await signTypedData(config, { account: address, ...getAuthorizationTypedData(action.args[0], chainId) })
        }
        const { request } = encodeBundlerExecutionRequest({ chainId, from: address, actions: plan.actions })
        return [{ kind: 'raw', label: 'Send Bundler3 transaction', to: request.to, data: request.data, value: BigInt(request.value) }]
      },
    }
    const steps: TxStep[] = [{
      kind: 'task',
      label: 'Check fresh state and risk limits',
      run: async () => {
        const { walletAssets } = await freshPlan({ health, checkAllowance: false, confirmed })
        return [
          ...(walletAssets > 0n ? [{ kind: 'approve' as const, label: `Approve ${snapshot.loanTokenSymbol} to GeneralAdapter1`, token: params.loanToken, spender: snapshot.generalAdapter1, amount: walletAssets }] : []),
          sign,
        ]
      },
    }]
    return steps
  }

  const marketError = form.marketId && !marketId ? 'Market ID must be a 32-byte hex string' : marketConfig.error?.message
  return {
    account: address,
    marketConfig: marketConfig.data,
    snapshot,
    route: routeQuote.data ?? null,
    syncRedeemBlocked,
    vaultSnapshot,
    depositSizing,
    activeSizing,
    strategy,
    constraints,
    redeemSizing,
    draft: gatedDraft,
    after,
    risk,
    pending,
    /** Preview is built from paused / placeholder / offline data: do not show its numbers as current. */
    stale,
    isLoading: isFirstLoad(marketConfig) || isFirstLoad(base),
    error: marketError || (base.error?.message ?? ''),
    buildSteps,
    isValidAddress: isAddress,
  }
}
