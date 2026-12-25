import { useEffect, useMemo, useState } from 'react'
import {
  encodeFunctionData,
  formatUnits,
  isAddress,
  numberToHex,
  parseAbi,
  parseUnits,
  type Hex,
} from 'viem'
import { getChainAddresses } from '@morpho-org/blue-sdk'
import { getAuthorizationTypedData } from '@morpho-org/blue-sdk-viem'
import {
  type DepositFlashAssetKind,
  type RedeemFlashAssetKind,
  type RepayMode,
  requiredLoanTokenForDepositAssetOut,
} from '../sdk/morphoBundlerOfficial.js'
import {
  SUPPORTED_LITE_PSM_ROUTES,
  encodeBundlerExecutionRequest,
  isMorphoAuthorizationAction,
  type BundlerExecutionAction,
  type SupportedLitePsmRouteConfig,
} from '@/lib/leverage/depositFunding'
import { MarketSelector } from './MarketSelector.js'
import {
  discoverErc4626MarketsOnChain,
  fetchMorphoChains,
  type DiscoveredVaultMarket,
  type MorphoChainInfo,
  supportsLocalMorphoChain,
} from '@/morphoMarketDiscovery'
import { useAccount, useChainId, usePublicClient, useWalletClient } from 'wagmi'
import { useAccountModal, useConnectModal } from '@rainbow-me/rainbowkit'
import { Link } from 'react-router'
import { ChainSwitcher } from '@/components/layout/ChainSwitcher'
import {
  type BuilderMode,
  type BaseSnapshot,
  type VaultSnapshot,
  type ResolvedDepositSizing,
  type DepositConstraintPreview,
  type ResolvedDepositStrategy,
} from '@/lib/leverage/types'
import {
  parseMarketParams,
  parseOptionalMarketId,
  parseOptionalTokenAmount,
  describeDepositAssetRoute,
  formatPercent,
  formatWadPercent,
  formatFactor,
  parseBps,
  assertAddress,
  stringifyForDisplay,
} from '@/lib/leverage/utils'
import {
  loadCustomLitePsmRoutes,
  persistCustomLitePsmRoutes,
  buildCustomLitePsmRouteKey,
  upsertCustomLitePsmRoute,
  formatLitePsmRouteConfig,
} from '@/lib/leverage/customRoutes'
import { previewDepositConstraints } from '@/lib/leverage/risk'
import { prepareBundle } from '@/lib/leverage/prepareBundle'
import { resolveDepositStrategy } from '@/lib/leverage/strategy'
import { fetchBaseSnapshot, fetchMarketConfigById, fetchVaultSnapshot } from '@/lib/leverage/snapshots'
import {
  resolveDepositSizing,
  readWithdrawShares,
  getRedeemFlashLoanTargetAssets,
  resolveRedeemSizing,
} from '@/lib/leverage/sizing'
import { buildBundleDraft } from '@/lib/leverage/draft'
import './styles.css'

type StatusTone = 'idle' | 'success' | 'error'

type StatusMessage = {
  tone: StatusTone
  text: string
}

const erc20ApproveAbi = parseAbi(['function approve(address spender,uint256 amount) returns (bool)'])

const defaultStatus: StatusMessage = {
  tone: 'idle',
  text: 'Connect a wallet, refresh the position snapshot, then build either a redeem or deposit Bundler3 transaction.',
}

export function BundlerApp() {
  const { address: account = '', chainId: walletChainId } = useAccount()
  const selectedChainId = useChainId()
  const chainId = walletChainId ?? selectedChainId
  const publicClient = usePublicClient({ chainId })
  const { data: walletClient } = useWalletClient({ chainId })
  const { openConnectModal } = useConnectModal()
  const { openAccountModal } = useAccountModal()
  const [status, setStatus] = useState<StatusMessage>(defaultStatus)
  const [lastTxHash, setLastTxHash] = useState<string>('')
  const [refreshingSnapshot, setRefreshingSnapshot] = useState<boolean>(false)
  const [sendingBundle, setSendingBundle] = useState<boolean>(false)
  const [baseSnapshot, setBaseSnapshot] = useState<BaseSnapshot | null>(null)
  const [snapshotError, setSnapshotError] = useState<string>('')
  const [vaultSnapshot, setVaultSnapshot] = useState<VaultSnapshot | null>(null)
  const [vaultError, setVaultError] = useState<string>('')
  const [lastTypedDataJson, setLastTypedDataJson] = useState<string>('')
  const [lastSignedRequestJson, setLastSignedRequestJson] = useState<string>('')
  const [resolvingMarketConfig, setResolvingMarketConfig] = useState<boolean>(false)
  const [marketConfigError, setMarketConfigError] = useState<string>('')
  const [resolvedMarketIdInput, setResolvedMarketIdInput] = useState<string>('')
  const [morphoChains, setMorphoChains] = useState<MorphoChainInfo[]>([])
  const [morphoChainsError, setMorphoChainsError] = useState<string>('')
  const [discoveringMarkets, setDiscoveringMarkets] = useState<boolean>(false)
  const [discoveredMarketsError, setDiscoveredMarketsError] = useState<string>('')
  const [discoveredVaultMarkets, setDiscoveredVaultMarkets] = useState<DiscoveredVaultMarket[]>([])
  const [discoveredMarketsChainId, setDiscoveredMarketsChainId] = useState<number | null>(null)
  const [customLitePsmRoutes, setCustomLitePsmRoutes] = useState<SupportedLitePsmRouteConfig[]>(() =>
    loadCustomLitePsmRoutes(),
  )

  const [loanToken, setLoanToken] = useState<string>('')
  const [collateralToken, setCollateralToken] = useState<string>('')
  const [oracle, setOracle] = useState<string>('')
  const [irm, setIrm] = useState<string>('')
  const [lltv, setLltv] = useState<string>('')
  const [marketIdInput, setMarketIdInput] = useState<string>('')
  const [loanTokenDecimals, setLoanTokenDecimals] = useState<string>('18')
  const [collateralTokenDecimals, setCollateralTokenDecimals] = useState<string>('18')
  const [vaultAddress, setVaultAddress] = useState<string>('')
  const [customPsmLoanToken, setCustomPsmLoanToken] = useState<string>('')
  const [customPsmVaultAsset, setCustomPsmVaultAsset] = useState<string>('')
  const [customPsmWrapper, setCustomPsmWrapper] = useState<string>('')

  const [builderMode, setBuilderMode] = useState<BuilderMode>('redeem')
  const [repayMode, setRepayMode] = useState<RepayMode>('full-shares')
  const [redeemFlashAssetKind, setRedeemFlashAssetKind] = useState<RedeemFlashAssetKind>('loan-token')
  const [depositFlashAssetKind, setDepositFlashAssetKind] = useState<DepositFlashAssetKind>('loan-token')
  const [depositFlashLoanAssets, setDepositFlashLoanAssets] = useState<string>('')
  const [depositWalletAssets, setDepositWalletAssets] = useState<string>('')
  const [depositFinalAmount, setDepositFinalAmount] = useState<string>('')
  const [depositFinalBorrowAmount, setDepositFinalBorrowAmount] = useState<string>('')
  const [repayAssets, setRepayAssets] = useState<string>('')
  const [withdrawAllCollateral, setWithdrawAllCollateral] = useState<boolean>(true)
  const [withdrawCollateralAssets, setWithdrawCollateralAssets] = useState<string>('')
  const [flashBufferBps, setFlashBufferBps] = useState<string>('30')
  const [depositSlippageBps, setDepositSlippageBps] = useState<string>('30')
  const [maxLtvAfter, setMaxLtvAfter] = useState<string>('')
  const [minHealthAfter, setMinHealthAfter] = useState<string>('')
  const [redeemSlippageBps, setRedeemSlippageBps] = useState<string>('30')
  const [authorizationDeadlineMinutes, setAuthorizationDeadlineMinutes] = useState<string>('30')
  const [autoRevoke, setAutoRevoke] = useState<boolean>(true)


  const currentMorphoChain = morphoChains.find((chain) => chain.id === chainId) ?? null
  const isChainSupportedLocally = supportsLocalMorphoChain(chainId)
  const isCurrentChainSupported = currentMorphoChain ? isChainSupportedLocally : morphoChainsError ? isChainSupportedLocally : false
  const currentMorphoAddress = isChainSupportedLocally ? getChainAddresses(chainId).morpho : null
  const hasDiscoveredMarketsForCurrentChain = discoveredMarketsChainId === chainId
  const selectedDiscoveredMarketId =
    discoveredVaultMarkets.find((market) => market.marketId.toLowerCase() === marketIdInput.trim().toLowerCase())?.marketId ?? ''
  const activeDepositAssetRoute = builderMode === 'deposit' ? vaultSnapshot?.depositAssetRoute ?? null : null
  const activeDepositAssetSymbol = vaultSnapshot?.assetSymbol ?? 'Vault asset'
  const currentChainLabel = currentMorphoChain
    ? `${currentMorphoChain.network} (${currentMorphoChain.currency})`
    : `Chain ${chainId}`
  const marketSelectorHelperText = !publicClient
    ? 'Connect a wallet to optionally discover markets, or paste a Market ID below and let Market Config auto-fill.'
    : !isCurrentChainSupported
      ? currentMorphoChain
        ? 'The current chain is not supported by the installed Morpho SDK.'
        : morphoChainsError || 'Switch to a Morpho-supported chain to discover markets.'
      : `Discovery is optional. Click Discover markets to browse Morpho listed ERC-4626 vaults on ${currentChainLabel}, or paste a Market ID below.`
  const hasResolvedCurrentMarketConfig =
    Boolean(marketIdInput.trim()) &&
    marketIdInput.trim().toLowerCase() === resolvedMarketIdInput &&
    !resolvingMarketConfig &&
    !marketConfigError
  const presetLitePsmRoutesForCurrentChain = useMemo(
    () => SUPPORTED_LITE_PSM_ROUTES.filter((route) => route.chainId === chainId),
    [chainId],
  )
  const customLitePsmRoutesForCurrentChain = useMemo(
    () => customLitePsmRoutes.filter((route) => route.chainId === chainId),
    [chainId, customLitePsmRoutes],
  )

  const resolvedDepositSizing = useMemo<{ result: ResolvedDepositSizing | null; error: string }>(() => {
    if (builderMode !== 'deposit' || !baseSnapshot || !vaultSnapshot) {
      return { result: null, error: '' }
    }
    if (vaultSnapshot.asset && vaultSnapshot.assetDecimals != null && !vaultSnapshot.depositAssetRoute) {
      return {
        result: null,
        error: `Deposit is not supported for vault asset ${vaultSnapshot.assetSymbol || vaultSnapshot.asset} from ${baseSnapshot.loanTokenSymbol}.`,
      }
    }
    if (!vaultSnapshot.depositAssetRoute || vaultSnapshot.assetDecimals == null) {
      return { result: null, error: '' }
    }

    try {
      return {
        result: resolveDepositSizing({
          flashAssetKind: depositFlashAssetKind,
          walletAssets: depositWalletAssets,
          flashAssets: depositFlashLoanAssets,
          totalDepositAssets: depositFinalAmount,
          finalBorrowAssets: depositFinalBorrowAmount,
          depositAssetRoute: vaultSnapshot.depositAssetRoute,
          snapshot: baseSnapshot,
          vaultSnapshot,
          loanTokenDecimals: baseSnapshot.loanTokenDecimals,
          vaultAssetSymbol: vaultSnapshot.assetSymbol ?? 'Vault asset',
        }),
        error: '',
      }
    } catch (error) {
      return {
        result: null,
        error: error instanceof Error ? error.message : 'Failed to size the deposit inputs.',
      }
    }
  }, [
    baseSnapshot,
    builderMode,
    depositFlashAssetKind,
    depositFinalAmount,
    depositFinalBorrowAmount,
    depositFlashLoanAssets,
    depositWalletAssets,
    vaultSnapshot?.wrappedFlashLoanRedeemAssets,
    vaultSnapshot?.wrappedFlashLoanRepaymentAssets,
    vaultSnapshot?.wrappedFlashLoanRequestedShares,
    vaultSnapshot?.wrappedFlashLoanShares,
    vaultSnapshot?.assetDecimals,
    vaultSnapshot?.assetSymbol,
    vaultSnapshot?.depositAssetRoute,
  ])
  const resolvedDepositStrategy = useMemo<{ result: ResolvedDepositStrategy | null; error: string }>(() => {
    if (
      builderMode !== 'deposit' ||
      !account ||
      !baseSnapshot ||
      !resolvedDepositSizing.result ||
      !vaultSnapshot ||
      !isAddress(vaultAddress)
    ) {
      return { result: null, error: '' }
    }

    try {
      if (!vaultSnapshot.depositAssetRoute) {
        return { result: null, error: '' }
      }

      return {
        result: resolveDepositStrategy({
          chainId,
          account: assertAddress(account),
          snapshot: baseSnapshot,
          vault: assertAddress(vaultAddress),
          depositAssetRoute: vaultSnapshot.depositAssetRoute,
          flashAssetKind: depositFlashAssetKind,
          requestedSizing: resolvedDepositSizing.result,
          previewDepositShares: vaultSnapshot.previewDepositShares,
          depositSlippageBps: parseBps(depositSlippageBps),
          authorizationDeadline: 1n,
          autoRevoke,
        }),
        error: '',
      }
    } catch (error) {
      return {
        result: null,
        error: error instanceof Error ? error.message : 'Failed to resolve the leverage loop strategy.',
      }
    }
  }, [
    account,
    autoRevoke,
    baseSnapshot,
    builderMode,
    chainId,
    depositFlashAssetKind,
    depositSlippageBps,
    resolvedDepositSizing.result,
    vaultAddress,
    vaultSnapshot,
  ])
  const depositConstraintPreview = useMemo<{ result: DepositConstraintPreview | null; error: string }>(() => {
    if (
      builderMode !== 'deposit' ||
      !account ||
      !baseSnapshot ||
      !resolvedDepositStrategy.result ||
      !vaultSnapshot ||
      !isAddress(vaultAddress)
    ) {
      return { result: null, error: '' }
    }

    try {
      if (!vaultSnapshot.depositAssetRoute) {
        return { result: null, error: '' }
      }

      return {
        result: previewDepositConstraints(resolvedDepositStrategy.result, baseSnapshot, vaultSnapshot.depositAssetRoute),
        error: '',
      }
    } catch (error) {
      return {
        result: null,
        error: error instanceof Error ? error.message : 'Failed to compute the current deposit limits.',
      }
    }
  }, [
    account,
    autoRevoke,
    baseSnapshot,
    builderMode,
    chainId,
    depositFlashAssetKind,
    depositSlippageBps,
    resolvedDepositStrategy.result,
    vaultAddress,
    vaultSnapshot,
  ])
  const activeDepositStrategy = resolvedDepositStrategy.result
  const activeDepositSizing = activeDepositStrategy?.solvedSizing ?? resolvedDepositSizing.result

  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        const chains = await fetchMorphoChains()
        if (cancelled) return
        setMorphoChains(chains)
        setMorphoChainsError('')
      } catch (error) {
        if (cancelled) return
        setMorphoChains([])
        setMorphoChainsError(error instanceof Error ? error.message : 'Failed to load Morpho supported chains.')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    persistCustomLitePsmRoutes(customLitePsmRoutes)
  }, [customLitePsmRoutes])

  useEffect(() => {
    setStatus(account ? { tone: 'success', text: 'Wallet connected. Select a market to load your position.' } : defaultStatus)
    setLastTxHash('')
    setBaseSnapshot(null)
    setVaultSnapshot(null)
    setLastTypedDataJson('')
    setLastSignedRequestJson('')
  }, [account, chainId])

  useEffect(() => {
    if (!publicClient || !isCurrentChainSupported) {
      setDiscoveringMarkets(false)
      setDiscoveredMarketsError('')
      setDiscoveredVaultMarkets([])
      setDiscoveredMarketsChainId(null)
      setResolvedMarketIdInput('')
      return
    }
    if (discoveredMarketsChainId === chainId) return

    setBaseSnapshot(null)
    setVaultSnapshot(null)
    setDiscoveredVaultMarkets([])
    setDiscoveredMarketsError('')
    setDiscoveredMarketsChainId(null)
    setResolvedMarketIdInput('')
  }, [publicClient, isCurrentChainSupported, discoveredMarketsChainId, chainId, customLitePsmRoutes])

  useEffect(() => {
    if (!publicClient || !account || !isCurrentChainSupported) {
      setBaseSnapshot(null)
      setSnapshotError(
        account
          ? currentMorphoChain
            ? 'The current chain is not supported by the installed Morpho SDK.'
            : morphoChainsError
              ? morphoChainsError
              : 'Switch to a Morpho-supported chain to load Morpho state.'
          : '',
      )
      return
    }
    if (!marketIdInput.trim()) {
      setBaseSnapshot(null)
      setSnapshotError('Paste a Market ID or click Discover markets.')
      return
    }
    if (resolvingMarketConfig) {
      setBaseSnapshot(null)
      setSnapshotError('Resolving market parameters from Market ID...')
      return
    }
    if (marketConfigError) {
      setBaseSnapshot(null)
      setSnapshotError(marketConfigError)
      return
    }
    if (marketIdInput.trim().toLowerCase() !== resolvedMarketIdInput) {
      setBaseSnapshot(null)
      setSnapshotError('Resolving market parameters from Market ID...')
      return
    }

    void refreshBaseSnapshot()
  }, [
    publicClient,
    account,
    isCurrentChainSupported,
    currentMorphoChain,
    marketConfigError,
    morphoChainsError,
    marketIdInput,
    resolvedMarketIdInput,
    resolvingMarketConfig,
    loanToken,
    collateralToken,
    oracle,
    irm,
    lltv,
  ])

  useEffect(() => {
    if (!publicClient || !isCurrentChainSupported) {
      setResolvingMarketConfig(false)
      setMarketConfigError('')
      setResolvedMarketIdInput('')
      return
    }

    let cancelled = false
    const trimmed = marketIdInput.trim()
    if (!trimmed) {
      setResolvingMarketConfig(false)
      setMarketConfigError('')
      setResolvedMarketIdInput('')
      return
    }

    let parsedMarketId: Hex
    try {
      parsedMarketId = parseOptionalMarketId(trimmed) as Hex
    } catch (error) {
      setResolvingMarketConfig(false)
      setMarketConfigError(error instanceof Error ? error.message : 'Invalid market id.')
      setResolvedMarketIdInput('')
      return
    }

    setResolvingMarketConfig(true)
    setMarketConfigError('')
    setResolvedMarketIdInput('')

    const timeoutId = window.setTimeout(() => {
      void (async () => {
        try {
          const config = await fetchMarketConfigById({
            client: publicClient,
            marketId: parsedMarketId,
            chainId,
          })
          if (cancelled) return

          setLoanToken(config.marketParams.loanToken)
          setCollateralToken(config.marketParams.collateralToken)
          setOracle(config.marketParams.oracle)
          setIrm(config.marketParams.irm)
          setLltv(config.marketParams.lltv.toString())
          setLoanTokenDecimals(String(config.loanTokenDecimals))
          setCollateralTokenDecimals(String(config.collateralTokenDecimals))
          setVaultAddress(config.marketParams.collateralToken)
          setMarketConfigError('')
          setResolvedMarketIdInput(parsedMarketId.toLowerCase())
        } catch (error) {
          if (cancelled) return
          setResolvedMarketIdInput('')
          setMarketConfigError(error instanceof Error ? error.message : 'Failed to resolve market parameters from Market ID.')
        } finally {
          if (!cancelled) setResolvingMarketConfig(false)
        }
      })()
    }, 250)

    return () => {
      cancelled = true
      window.clearTimeout(timeoutId)
    }
  }, [publicClient, isCurrentChainSupported, chainId, marketIdInput])

  useEffect(() => {
    if (!publicClient || !account || !isCurrentChainSupported) {
      setVaultSnapshot(null)
      setVaultError('')
      return
    }

    try {
      const withdrawShares =
        builderMode === 'redeem'
          ? readWithdrawShares({
              withdrawAllCollateral,
              withdrawCollateralAssets,
              collateralTokenDecimals,
              collateralFromSnapshot: baseSnapshot?.collateral,
            })
          : 0n
      const depositAssets =
        builderMode === 'deposit'
          ? resolvedDepositSizing.result?.totalDepositAssets ?? 0n
          : 0n
      const wrappedFlashLoanTargetAssets =
        builderMode === 'redeem' && redeemFlashAssetKind === 'vault-shares' && baseSnapshot
          ? getRedeemFlashLoanTargetAssets({
              snapshot: baseSnapshot,
              repayAssets,
              flashBufferBps,
            })
          : 0n
      const wrappedFlashLoanTargetShares =
        builderMode === 'deposit' && depositFlashAssetKind === 'vault-shares' && baseSnapshot
          ? parseOptionalTokenAmount({
              value: depositFlashLoanAssets,
              label: 'Flash loan shares',
              decimals: baseSnapshot.collateralTokenDecimals,
            }) ?? 0n
          : 0n

      if (!isAddress(vaultAddress) || (builderMode === 'redeem' && (!withdrawShares || withdrawShares <= 0n))) {
        setVaultSnapshot(null)
        setVaultError('')
        return
      }

      void refreshVaultSnapshot({
        shares: withdrawShares,
        assets: depositAssets,
        wrappedFlashLoanTargetAssets,
        wrappedFlashLoanTargetShares,
        maxWrappedFlashLoanShares: baseSnapshot?.maxWrappedFlashLoanShares,
      })
    } catch (error) {
      setVaultSnapshot(null)
      setVaultError(error instanceof Error ? error.message : 'Failed to parse the vault preview inputs.')
    }
  }, [
    builderMode,
    publicClient,
    account,
    isCurrentChainSupported,
    customLitePsmRoutes,
    vaultAddress,
    depositFlashAssetKind,
    depositFlashLoanAssets,
    redeemFlashAssetKind,
    repayAssets,
    flashBufferBps,
    resolvedDepositSizing.result?.totalDepositAssets,
    withdrawAllCollateral,
    withdrawCollateralAssets,
    collateralTokenDecimals,
    baseSnapshot?.collateral,
    baseSnapshot?.borrowAssets,
    baseSnapshot?.estimatedFullRepayAssets,
    baseSnapshot?.loanTokenDecimals,
    baseSnapshot?.maxWrappedFlashLoanShares,
  ])

  // Compute redeem sizing from user-entered repay / withdraw amounts
  const redeemSizing = useMemo(() => resolveRedeemSizing({
    builderMode, baseSnapshot, vaultSnapshot, repayAssets,
    withdrawCollateralAssets, flashBufferBps, redeemFlashAssetKind, loanTokenDecimals,
  }), [builderMode, baseSnapshot, vaultSnapshot, repayAssets, withdrawCollateralAssets, flashBufferBps, redeemFlashAssetKind, loanTokenDecimals])

  // Sync auto-computed repayMode / withdrawAll into state
  useEffect(() => {
    if (builderMode !== 'redeem') return
    setRepayMode(redeemSizing.resolvedRepayMode)
    setWithdrawAllCollateral(redeemSizing.resolvedWithdrawAll)
  }, [
    builderMode,
    redeemSizing.resolvedRepayMode,
    redeemSizing.resolvedWithdrawAll,
  ])

  const draft = useMemo(() => buildBundleDraft({
    account, authorizationDeadlineMinutes, autoRevoke, baseSnapshot,
    builderMode, chainId, collateralToken, collateralTokenDecimals,
    hasMorphoChain: Boolean(currentMorphoChain), depositSlippageBps, activeDepositSizing, activeDepositStrategy,
    resolvedDepositSizing, resolvedDepositStrategy, irm, isCurrentChainSupported,
    loanToken, lltv, morphoChainsError, oracle,
    redeemFlashAssetKind, redeemSlippageBps, redeemSizing, snapshotError,
    vaultAddress, vaultError, vaultSnapshot, withdrawAllCollateral,
    withdrawCollateralAssets,
    now: Date.now(),
  }), [
    account, authorizationDeadlineMinutes, autoRevoke, baseSnapshot,
    builderMode, chainId, collateralToken, collateralTokenDecimals,
    currentMorphoChain, depositSlippageBps, activeDepositSizing, activeDepositStrategy,
    resolvedDepositSizing, resolvedDepositStrategy, irm, isCurrentChainSupported,
    loanToken, lltv, morphoChainsError, oracle,
    redeemFlashAssetKind, redeemSlippageBps, redeemSizing, snapshotError,
    vaultAddress, vaultError, vaultSnapshot, withdrawAllCollateral,
    withdrawCollateralAssets,
  ])

  const actionJson = draft.plan ? stringifyForDisplay(draft.plan.actions) : ''
  const previewShares = draft.previewShares
  const previewAmount = draft.previewAssets
  const previewExpectedRepayAssets = draft.expectedRepayAssets
  const previewExpectedBorrowAssets = draft.expectedBorrowAssets
  const previewEstimatedNetAssets = draft.estimatedNetAssets
  const redeemPreview = draft.executionPreview?.kind === 'redeem' ? draft.executionPreview : null
  const depositPreview = draft.executionPreview?.kind === 'deposit' ? draft.executionPreview : null
  const typedDataJson = draft.plan
    ? stringifyForDisplay(
        [draft.plan.authorization.authorizeTypedData, draft.plan.authorization.revokeTypedData].filter(Boolean),
      )
    : ''

  async function refreshBaseSnapshot() {
    if (!publicClient || !account) return

    setRefreshingSnapshot(true)
    setSnapshotError('')

    try {
      const snapshot = await fetchBaseSnapshot({
        client: publicClient,
        account: assertAddress(account),
        marketId: parseOptionalMarketId(marketIdInput),
        marketParams: parseMarketParams({ loanToken, collateralToken, oracle, irm, lltv }),
        chainId,
      })

      setBaseSnapshot(snapshot)
      syncMarketInputsFromSnapshot(snapshot)
      setLoanTokenDecimals(String(snapshot.loanTokenDecimals))
      setCollateralTokenDecimals(String(snapshot.collateralTokenDecimals))
      let shouldHydrateRepayAssets = builderMode === 'redeem' && (repayMode !== 'exact-assets' || !repayAssets.trim())
      if (shouldHydrateRepayAssets) {
        try {
          shouldHydrateRepayAssets = parseUnits(repayAssets, snapshot.loanTokenDecimals) === 0n
        } catch {
          shouldHydrateRepayAssets = true
        }
      }
      if (builderMode === 'redeem' && shouldHydrateRepayAssets) {
        setRepayAssets(formatUnits(snapshot.borrowAssets, snapshot.loanTokenDecimals))
      }

      if (builderMode === 'redeem' && withdrawAllCollateral) {
        setWithdrawCollateralAssets(formatUnits(snapshot.collateral, snapshot.collateralTokenDecimals))
      }

      setStatus({
        tone: 'success',
        text: 'Loaded the latest Morpho position, wallet balances, allowance, user nonce, and token metadata.',
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to refresh the Morpho snapshot.'
      setBaseSnapshot(null)
      setSnapshotError(message)
      setStatus({ tone: 'error', text: message })
    } finally {
      setRefreshingSnapshot(false)
    }
  }

  async function refreshVaultSnapshot(parameters: {
    shares: bigint
    assets: bigint
    wrappedFlashLoanTargetAssets?: bigint
    wrappedFlashLoanTargetShares?: bigint
    maxWrappedFlashLoanShares?: bigint
  }) {
    if (!publicClient) return

    setVaultError('')

    try {
      const snapshot = await fetchVaultSnapshot({
        client: publicClient,
        vault: assertAddress(vaultAddress),
        shares: parameters.shares,
        assets: parameters.assets,
        wrappedFlashLoanTargetAssets: parameters.wrappedFlashLoanTargetAssets,
        wrappedFlashLoanTargetShares: parameters.wrappedFlashLoanTargetShares,
        maxWrappedFlashLoanShares: parameters.maxWrappedFlashLoanShares,
        chainId,
        loanToken: isAddress(loanToken) ? assertAddress(loanToken) : null,
        customLitePsmRoutes,
      })

      setVaultSnapshot(snapshot)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load the vault preview.'
      setVaultSnapshot(null)
      setVaultError(message)
    }
  }

  async function refreshDiscoveredVaultMarkets() {
    if (!publicClient || !isCurrentChainSupported) return

    setDiscoveringMarkets(true)
    setDiscoveredMarketsError('')

    try {
      const markets = await discoverErc4626MarketsOnChain({
        client: publicClient,
        chainId,
        customLitePsmRoutes,
      })

      setDiscoveredVaultMarkets(markets)
      setDiscoveredMarketsChainId(chainId)

      if (markets.length === 0) {
        setDiscoveredMarketsError(
          'No ERC-4626 collateral markets with either a direct loan-token vault asset or a supported PSM deposit route (preset or custom) were found on this chain.',
        )
        return
      }
    } catch (error) {
      setDiscoveredVaultMarkets([])
      setDiscoveredMarketsChainId(chainId)
      setDiscoveredMarketsError(
        error instanceof Error ? error.message : 'Failed to discover ERC-4626 markets on the current chain.',
      )
    } finally {
      setDiscoveringMarkets(false)
    }
  }

  async function sendBundle() {
    setStatus({
      tone: 'idle',
      text: `Preparing ${builderMode === 'redeem' ? 'redeem' : 'deposit'} Bundler3 transaction...`,
    })
    if (!publicClient || !walletClient || !account) {
      setStatus({ tone: 'error', text: 'Connect a wallet before sending the bundle.' })
      return
    }
    if (!isCurrentChainSupported) {
      setStatus({
        tone: 'error',
        text: currentMorphoChain
          ? 'The current chain is not supported by the installed Morpho SDK.'
          : morphoChainsError || 'Switch to a Morpho-supported chain before sending.',
      })
      return
    }

    setSendingBundle(true)
    setLastTxHash('')

    try {
      setStatus({ tone: 'idle', text: 'Refreshing Morpho state and vault preview before signing...' })

      const { plan, freshBaseSnapshot, freshVaultSnapshot } = await prepareBundle({
        publicClient, account, chainId, marketIdInput,
        loanToken, collateralToken, oracle, irm,
        lltv, builderMode, repayAssets, flashBufferBps,
        authorizationDeadlineMinutes, withdrawAllCollateral, withdrawCollateralAssets, depositFlashAssetKind,
        depositFlashLoanAssets, vaultAddress, redeemFlashAssetKind, customLitePsmRoutes,
        depositWalletAssets, depositFinalAmount, depositFinalBorrowAmount, redeemSlippageBps,
        depositSlippageBps, autoRevoke,
      })

      const morphoSignatureActions = plan.actions.filter(
        (action: BundlerExecutionAction) => isMorphoAuthorizationAction(action) && action.args[1] == null,
      )
      setLastTypedDataJson(
        stringifyForDisplay(
          morphoSignatureActions.map((action: BundlerExecutionAction) =>
            isMorphoAuthorizationAction(action) ? getAuthorizationTypedData(action.args[0], chainId) : null,
          ),
        ),
      )

      if (morphoSignatureActions.length > 0) {
        setStatus({ tone: 'idle', text: 'Requesting Morpho authorization signatures...' })
        for (const action of morphoSignatureActions) {
          if (action.type !== 'morphoSetAuthorizationWithSig') continue
          const authorization = action.args[0]
          const typedData = getAuthorizationTypedData(authorization, chainId)
          const signature = await walletClient.signTypedData({ ...typedData, account })
          action.args[1] = signature
        }
      }

      const { request: finalRequest } = encodeBundlerExecutionRequest({
        chainId,
        from: assertAddress(account),
        actions: plan.actions,
      })

      setLastSignedRequestJson(stringifyForDisplay(finalRequest))
      setStatus({ tone: 'idle', text: 'Requesting wallet confirmation for the Bundler3 transaction...' })

      const txHash = await walletClient.sendTransaction({
        account,
        to: finalRequest.to,
        data: finalRequest.data,
        value: BigInt(finalRequest.value),
      })

      setBaseSnapshot(freshBaseSnapshot)
      syncMarketInputsFromSnapshot(freshBaseSnapshot)
      setVaultSnapshot(freshVaultSnapshot)
      setLastTxHash(String(txHash))
      setStatus({
        tone: 'success',
        text: `Bundler3 ${builderMode === 'redeem' ? 'redeem' : 'deposit'} transaction submitted. The wallet signed Morpho authorization off-chain and sent one standard on-chain transaction.`,
      })
    } catch (error) {
      setStatus({
        tone: 'error',
        text: error instanceof Error ? error.message : 'Failed to send the Bundler3 transaction.',
      })
    } finally {
      setSendingBundle(false)
    }
  }

  function syncMarketInputsFromSnapshot(snapshot: BaseSnapshot) {
    setMarketIdInput(snapshot.marketId)
    setResolvedMarketIdInput(snapshot.marketId.toLowerCase())
    setLoanToken(snapshot.marketParams.loanToken)
    setCollateralToken(snapshot.marketParams.collateralToken)
    setOracle(snapshot.marketParams.oracle)
    setIrm(snapshot.marketParams.irm)
    setLltv(snapshot.marketParams.lltv.toString())
    setVaultAddress(snapshot.marketParams.collateralToken)
  }

  function applyDiscoveredMarket(market: DiscoveredVaultMarket) {
    setMarketIdInput(market.marketId)
    setResolvedMarketIdInput(market.marketId.toLowerCase())
    setLoanToken(market.marketParams.loanToken)
    setCollateralToken(market.marketParams.collateralToken)
    setOracle(market.marketParams.oracle)
    setIrm(market.marketParams.irm)
    setLltv(market.marketParams.lltv.toString())
    setLoanTokenDecimals(String(market.loanTokenDecimals))
    setCollateralTokenDecimals(String(market.collateralTokenDecimals))
    setVaultAddress(market.vaultAddress)
  }

  function applyMaxFlashLoan() {
    if (!baseSnapshot) return

    const nextValue =
      depositFlashAssetKind === 'vault-shares'
        ? formatUnits(baseSnapshot.maxWrappedFlashLoanShares, baseSnapshot.collateralTokenDecimals)
        : formatUnits(baseSnapshot.maxFlashLoanAssets, baseSnapshot.loanTokenDecimals)
    setDepositFlashLoanAssets(nextValue)
    setStatus({
      tone: 'success',
      text:
        depositFlashAssetKind === 'vault-shares'
          ? `Filled Flash loan shares with Morpho's current max wrapped-share liquidity: ${nextValue} ${baseSnapshot.collateralTokenSymbol}.`
          : `Filled Flash loan size with Morpho's current max flash-loan liquidity: ${nextValue} ${baseSnapshot.loanTokenSymbol}.`,
    })
  }

  function applyWalletBalance() {
    if (!baseSnapshot) return
    const nextValue = formatUnits(baseSnapshot.walletLoanTokenBalance, baseSnapshot.loanTokenDecimals)
    setDepositWalletAssets(nextValue)
    setStatus({
      tone: 'success',
      text: `Filled Wallet loan-token usage with the connected wallet balance: ${nextValue} ${baseSnapshot.loanTokenSymbol}.`,
    })
  }

  async function approveLoanToken() {
    if (!walletClient || !account || !baseSnapshot) {
      setStatus({ tone: 'error', text: 'Connect a wallet and refresh the snapshot before approving.' })
      return
    }

    try {
      const amount = resolvedDepositSizing.result?.walletAssets ?? 0n
      if (amount <= 0n) {
        throw new Error('Wallet assets must be greater than zero before approving.')
      }
      if (amount <= baseSnapshot.walletLoanTokenAllowanceToAdapter) {
        setStatus({ tone: 'success', text: 'Current GeneralAdapter1 allowance already covers the requested wallet assets.' })
        return
      }

      setStatus({ tone: 'idle', text: 'Requesting wallet confirmation for the exact ERC20 approval...' })

      const approveData = encodeFunctionData({
        abi: erc20ApproveAbi,
        functionName: 'approve',
        args: [baseSnapshot.generalAdapter1, amount],
      })
      const txHash = await walletClient.sendTransaction({
        account,
        to: baseSnapshot.marketParams.loanToken,
        data: approveData,
        value: 0n,
      })

      setLastTxHash(String(txHash))
      setStatus({
        tone: 'success',
        text: `Approval transaction submitted for ${baseSnapshot.loanTokenSymbol}. Refresh the snapshot after it confirms to update the allowance.`,
      })
    } catch (error) {
      setStatus({
        tone: 'error',
        text: error instanceof Error ? error.message : 'Failed to submit the ERC20 approval.',
      })
    }
  }

  function addCustomLitePsmRoute() {
    try {
      const resolvedLoanToken = customPsmLoanToken.trim() || loanToken.trim()
      const resolvedVaultAsset = customPsmVaultAsset.trim() || vaultSnapshot?.asset || ''
      const resolvedWrapper = customPsmWrapper.trim()

      if (!resolvedLoanToken) throw new Error('Custom PSM loan token is required.')
      if (!resolvedVaultAsset) throw new Error('Custom PSM vault asset is required.')
      if (!resolvedWrapper) throw new Error('Custom LitePSM wrapper is required.')

      const nextRoute: SupportedLitePsmRouteConfig = {
        chainId,
        loanToken: assertAddress(resolvedLoanToken),
        vaultAsset: assertAddress(resolvedVaultAsset),
        wrapper: assertAddress(resolvedWrapper),
      }

      if (nextRoute.loanToken.toLowerCase() === nextRoute.vaultAsset.toLowerCase()) {
        throw new Error('Custom PSM route is only needed when loan token and vault asset differ.')
      }

      setCustomLitePsmRoutes((currentRoutes) => upsertCustomLitePsmRoute(currentRoutes, nextRoute))
      setCustomPsmLoanToken('')
      setCustomPsmVaultAsset('')
      setCustomPsmWrapper('')
      setStatus({
        tone: 'success',
        text: `Saved custom PSM route for chain ${chainId}: ${nextRoute.loanToken} -> ${nextRoute.vaultAsset}.`,
      })
    } catch (error) {
      setStatus({
        tone: 'error',
        text: error instanceof Error ? error.message : 'Failed to save the custom PSM route.',
      })
    }
  }

  function removeCustomLitePsmRoute(routeToRemove: SupportedLitePsmRouteConfig) {
    setCustomLitePsmRoutes((currentRoutes) =>
      currentRoutes.filter(
        (route) =>
          !(
            route.chainId === routeToRemove.chainId &&
            route.loanToken.toLowerCase() === routeToRemove.loanToken.toLowerCase() &&
            route.vaultAsset.toLowerCase() === routeToRemove.vaultAsset.toLowerCase() &&
            route.wrapper.toLowerCase() === routeToRemove.wrapper.toLowerCase()
          ),
      ),
    )
    setStatus({
      tone: 'success',
      text: `Removed custom PSM route for chain ${routeToRemove.chainId}.`,
    })
  }

  return (
    <div className="admin-shell">
      {/* ── Top bar ── */}
      <header className="topbar">
        <div className="topbar__brand">
          <Link className="topbar__name" to="/">← Console</Link>
          <span className="topbar__tag">Bundler3 Flash Engine</span>
        </div>
        <ChainSwitcher />
        <div className="topbar__chip">
          {account ? `${account.slice(0, 6)}…${account.slice(-4)}` : 'Not connected'}
        </div>
        <button className="topbar__connect-btn" onClick={account ? openAccountModal : openConnectModal} type="button">
          {account ? 'Account' : 'Connect wallet'}
        </button>
      </header>

      {/* ── Sidebar ── */}
      <nav className="sidebar">
        <div className="workflow-label">Workflow</div>
        <div className="workflow-steps">

          {/* Step 1: Connect */}
          <a className={`workflow-step ${account ? 'workflow-step--done' : 'workflow-step--active'}`} href="#snapshot">
            <span className="workflow-step__badge">{account ? '✓' : '1'}</span>
            <div className="workflow-step__content">
              <div className="workflow-step__title">Connect Wallet</div>
              <div className="workflow-step__sub">{account ? `${account.slice(0,6)}…${account.slice(-4)}` : 'Not connected'}</div>
            </div>
            <span className="workflow-step__line" />
          </a>

          {/* Step 2: Select Market */}
          <a className={`workflow-step ${hasResolvedCurrentMarketConfig ? 'workflow-step--done' : account ? 'workflow-step--active' : ''}`} href="#market">
            <span className="workflow-step__badge">{hasResolvedCurrentMarketConfig ? '✓' : '2'}</span>
            <div className="workflow-step__content">
              <div className="workflow-step__title">Select Market</div>
              <div className="workflow-step__sub">{hasResolvedCurrentMarketConfig ? 'Market loaded' : 'Browse or paste ID'}</div>
            </div>
            <span className="workflow-step__line" />
          </a>

          {/* Step 3: Load Snapshot */}
          <a className={`workflow-step ${baseSnapshot ? 'workflow-step--done' : hasResolvedCurrentMarketConfig ? 'workflow-step--active' : ''}`} href="#snapshot">
            <span className="workflow-step__badge">{baseSnapshot ? '✓' : '3'}</span>
            <div className="workflow-step__content">
              <div className="workflow-step__title">Load Snapshot</div>
              <div className="workflow-step__sub">
                {baseSnapshot
                  ? `${baseSnapshot.loanTokenSymbol} / ${baseSnapshot.collateralTokenSymbol}`
                  : 'Refresh position'}
              </div>
            </div>
            <span className="workflow-step__line" />
          </a>

          {/* Step 4: Build Plan */}
          <a className={`workflow-step ${draft.plan && !draft.error ? 'workflow-step--done' : baseSnapshot ? 'workflow-step--active' : ''}`} href="#plan">
            <span className="workflow-step__badge">{draft.plan && !draft.error ? '✓' : '4'}</span>
            <div className="workflow-step__content">
              <div className="workflow-step__title">Build Plan</div>
              <div className="workflow-step__sub">{builderMode === 'redeem' ? 'Flash-loan exit' : 'Leveraged deposit'}</div>
            </div>
            <span className="workflow-step__line" />
          </a>

          {/* Step 5: Sign & Send */}
          <a className={`workflow-step ${lastTxHash ? 'workflow-step--done' : draft.plan && !draft.error ? 'workflow-step--active' : ''}`} href="#preview">
            <span className="workflow-step__badge">{lastTxHash ? '✓' : '5'}</span>
            <div className="workflow-step__content">
              <div className="workflow-step__title">Sign &amp; Send</div>
              <div className="workflow-step__sub">{lastTxHash ? 'Submitted' : 'Review and execute'}</div>
            </div>
          </a>

        </div>

        <div className="sidebar__divider" />
        <div className="sidebar__section-label">Debug</div>
        <a className="sidebar__item" href="#payloads">
          <svg className="sidebar__item-icon" viewBox="0 0 16 16" fill="currentColor"><path d="M3 2h10l2 4v8H1V6zm2 1l-1 3h8l-1-3z"/></svg>
          Payloads
        </a>

        <div className="sidebar__divider" />
        <div className="sidebar__status">
          <div className="sidebar__status-label">Status</div>
          <div className={`sidebar__status-text sidebar__status-text--${status.tone}`}>{status.text}</div>
        </div>
      </nav>

      {/* ── Main content ── */}
      <main className="main-content">

        {/* Workflow progress bar */}
        <div className="progress-bar-wrap">
          {[
            { label: 'Connect', done: Boolean(account) },
            { label: 'Market', done: hasResolvedCurrentMarketConfig },
            { label: 'Snapshot', done: Boolean(baseSnapshot) },
            { label: 'Plan', done: Boolean(draft.plan && !draft.error) },
            { label: 'Send', done: Boolean(lastTxHash) },
          ].map((step, i, arr) => (
            <div key={step.label} className={`progress-step ${step.done ? 'progress-step--done' : i === arr.findIndex(s => !s.done) ? 'progress-step--active' : ''}`}>
              <span className="progress-step__dot" />
              <span className="progress-step__label">{step.label}</span>
              {i < arr.length - 1 && <span className="progress-step__connector" />}
            </div>
          ))}
        </div>

        {lastTxHash ? (
          <div className="status-banner status-banner--success">
            ✓ Transaction submitted: <span className="mono">{lastTxHash}</span>
          </div>
        ) : null}

        <div className="content-grid">

          {/* ── Market Discovery ── */}
          <section className="panel panel--wide" id="market">
            <div className="panel__heading">
              <div className="panel__heading-left">
                <span className="step-num">2</span>
                <h2>Select Market</h2>
              </div>
              <span className="pill">{currentChainLabel}</span>
            </div>
            <MarketSelector
              markets={discoveredVaultMarkets}
              selectedMarketId={selectedDiscoveredMarketId}
              chainLabel={currentChainLabel}
              helperText={marketSelectorHelperText}
              hasLoadedMarkets={hasDiscoveredMarketsForCurrentChain}
              discovering={discoveringMarkets}
              discoveredMarketsError={discoveredMarketsError}
              refreshDisabled={!publicClient || !isCurrentChainSupported || discoveringMarkets}
              onRefresh={() => void refreshDiscoveredVaultMarkets()}
              onSelectMarket={applyDiscoveredMarket}
            />
          </section>

          {/* ── Market Config ── */}
          <section className="panel" id="config">
            <div className="panel__heading">
              <div className="panel__heading-left">
                <span className="step-num step-num--sub">2b</span>
                <h2>Market Config</h2>
              </div>
              <span className="pill pill--soft">Auto-fill from ID</span>
            </div>
            <div className="market-manual">
              <p className="market-manual__copy">
                Paste a Morpho Market ID — loan token, collateral, oracle, IRM, decimals, and vault address are resolved automatically.
              </p>
              <div className="market-manual__fields">
                <TextField label="Market ID" value={marketIdInput} onChange={setMarketIdInput} />
              </div>
              {resolvingMarketConfig ? <div className="warning">Resolving market parameters…</div> : null}
              {marketConfigError ? <div className="warning">{marketConfigError}</div> : null}
              <div className="wallet-grid">
                <Stat label="Loan token" value={hasResolvedCurrentMarketConfig ? loanToken : '—'} monospace />
                <Stat label="Collateral token" value={hasResolvedCurrentMarketConfig ? collateralToken : '—'} monospace />
                <Stat label="Oracle" value={hasResolvedCurrentMarketConfig ? oracle : '—'} monospace />
                <Stat label="IRM" value={hasResolvedCurrentMarketConfig ? irm : '—'} monospace />
                <Stat label="LLTV (wad)" value={hasResolvedCurrentMarketConfig ? lltv : '—'} monospace />
                <Stat label="Loan decimals" value={hasResolvedCurrentMarketConfig ? loanTokenDecimals : '—'} />
                <Stat label="Collateral decimals" value={hasResolvedCurrentMarketConfig ? collateralTokenDecimals : '—'} />
                <Stat label="ERC-4626 vault" value={hasResolvedCurrentMarketConfig ? vaultAddress : '—'} monospace />
              </div>
              <div className="note" style={{ marginTop: 16 }}>
                <p>
                  <strong>Built-in PSM presets.</strong>{' '}
                  {presetLitePsmRoutesForCurrentChain.length > 0
                    ? presetLitePsmRoutesForCurrentChain.map((route) => formatLitePsmRouteConfig(route)).join(' | ')
                    : 'No built-in PSM preset is configured for the current chain.'}
                </p>
                <p>
                  <strong>Custom PSM routes.</strong>{' '}
                  {customLitePsmRoutesForCurrentChain.length > 0
                    ? `${customLitePsmRoutesForCurrentChain.length} custom route(s) configured for this chain. Custom routes override matching built-in presets.`
                    : 'No custom route configured for the current chain.'}
                </p>
              </div>
              <div className="wallet-grid" style={{ marginTop: 16 }}>
                <TextField
                  label={`Custom PSM loan token (${currentChainLabel})`}
                  value={customPsmLoanToken}
                  onChange={setCustomPsmLoanToken}
                />
                <TextField
                  label="Custom PSM vault asset"
                  value={customPsmVaultAsset}
                  onChange={setCustomPsmVaultAsset}
                />
                <TextField
                  label="Custom LitePSM wrapper"
                  value={customPsmWrapper}
                  onChange={setCustomPsmWrapper}
                />
              </div>
              <div className="actions" style={{ marginTop: 16 }}>
                <button className="ghost-button" onClick={addCustomLitePsmRoute} type="button">
                  Add or update custom route
                </button>
                <button
                  className="ghost-button"
                  onClick={() => {
                    setCustomPsmLoanToken(loanToken)
                    setCustomPsmVaultAsset(vaultSnapshot?.asset ?? '')
                  }}
                  type="button"
                  disabled={!loanToken && !vaultSnapshot?.asset}
                >
                  Use current market pair
                </button>
              </div>
              <div style={{ marginTop: 16 }}>
                {customLitePsmRoutesForCurrentChain.length > 0 ? (
                  customLitePsmRoutesForCurrentChain.map((route) => (
                    <div className="actions" key={buildCustomLitePsmRouteKey(route)} style={{ marginTop: 8 }}>
                      <span className="mono">{formatLitePsmRouteConfig(route)}</span>
                      <button className="ghost-button" onClick={() => removeCustomLitePsmRoute(route)} type="button">
                        Remove
                      </button>
                    </div>
                  ))
                ) : (
                  <div className="warning" style={{ marginTop: 8 }}>
                    Add a custom route when the market needs LitePSM but the current chain preset list does not include it yet.
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* ── Wallet + Snapshot (left) ── */}
          <section className="panel" id="snapshot">
            <div className="panel__heading">
              <div className="panel__heading-left">
                <span className="step-num">1</span>
                <h2>Connect Wallet</h2>
              </div>
              <span className="pill">{account ? 'Connected' : 'Disconnected'}</span>
            </div>
            <div className="actions">
              <button
                className="primary-button"
                onClick={refreshBaseSnapshot}
                type="button"
                disabled={!publicClient || !account || refreshingSnapshot || !isCurrentChainSupported}
              >
                {refreshingSnapshot ? 'Refreshing…' : 'Refresh snapshot'}
              </button>
            </div>
            <div className="wallet-grid">
              <Stat label="Account" value={account || 'Not connected'} monospace />
              <Stat label="Chain" value={currentMorphoChain ? `${currentMorphoChain.network} (${chainId})` : `${chainId} (${numberToHex(chainId)})`} monospace />
              <Stat label="Morpho" value={currentMorphoAddress || 'Unsupported'} monospace />
              <Stat label="Bundler3" value={baseSnapshot?.bundler3 || '—'} monospace />
              <Stat label="GeneralAdapter1" value={baseSnapshot?.generalAdapter1 || '—'} monospace />
              <Stat label="Authorized now" value={baseSnapshot ? (baseSnapshot.isBundlerAuthorized ? 'Yes' : 'No') : '—'} />
            </div>
            <div className="note">
              <p><strong>Trust model.</strong> The only temporary privilege is Morpho authorization for <code>GeneralAdapter1</code>. Keep <strong>Auto revoke</strong> enabled to remove it in the same transaction.</p>
            </div>
          </section>

          {/* ── Position Snapshot (right) ── */}
          <section className="panel">
            <div className="panel__heading">
              <div className="panel__heading-left">
                <span className="step-num">3</span>
                <h2>Position Snapshot</h2>
              </div>
              <span className={`pill ${baseSnapshot ? 'pill--green' : ''}`}>{baseSnapshot ? 'Loaded' : 'Pending'}</span>
            </div>
            <div className="wallet-grid">
              <Stat label="Market ID" value={baseSnapshot?.marketId || marketIdInput || '—'} monospace />
              <Stat label="Borrow assets" value={baseSnapshot ? `${formatUnits(baseSnapshot.borrowAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}` : '—'} />
              <Stat label="Borrow shares" value={baseSnapshot ? baseSnapshot.borrowShares.toString() : '—'} monospace />
              <Stat label="Collateral" value={baseSnapshot ? `${formatUnits(baseSnapshot.collateral, baseSnapshot.collateralTokenDecimals)} ${baseSnapshot.collateralTokenSymbol}` : '—'} />
              <Stat label="Current LTV" value={baseSnapshot ? formatWadPercent(baseSnapshot.accrualPosition.ltv) : '—'} />
              <Stat label="Health factor" value={baseSnapshot ? formatFactor(baseSnapshot.accrualPosition.healthFactor) : '—'} />
              <Stat label="Borrow APY" value={baseSnapshot ? formatPercent(baseSnapshot.market.borrowApy) : '—'} />
              <Stat label="Supply APY" value={baseSnapshot ? formatPercent(baseSnapshot.market.supplyApy) : '—'} />
              <Stat label="Utilization" value={baseSnapshot ? formatWadPercent(baseSnapshot.market.utilization) : '—'} />
              <Stat label="Full repay est." value={baseSnapshot ? `${formatUnits(baseSnapshot.estimatedFullRepayAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}` : '—'} />
              <Stat label="Max flash loan" value={baseSnapshot ? `${formatUnits(baseSnapshot.maxFlashLoanAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}` : '—'} />
              <Stat label="Max wrapped flash" value={baseSnapshot ? `${formatUnits(baseSnapshot.maxWrappedFlashLoanShares, baseSnapshot.collateralTokenDecimals)} ${baseSnapshot.collateralTokenSymbol}` : '—'} />
              <Stat label="Market borrow liquidity" value={baseSnapshot ? `${formatUnits(baseSnapshot.marketBorrowLiquidityAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}` : '—'} />
              <Stat label="Morpho nonce" value={baseSnapshot ? baseSnapshot.morphoNonce.toString() : '—'} monospace />
              <Stat label="Wallet loan bal." value={baseSnapshot ? `${formatUnits(baseSnapshot.walletLoanTokenBalance, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}` : '—'} />
              <Stat label="Adapter allowance" value={baseSnapshot ? `${formatUnits(baseSnapshot.walletLoanTokenAllowanceToAdapter, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}` : '—'} />
              <Stat
                label="Vault asset"
                value={
                  vaultSnapshot?.asset
                    ? `${vaultSnapshot.assetSymbol || 'Unknown'} (${vaultSnapshot.asset})`
                    : vaultError || '—'
                }
                monospace={Boolean(vaultSnapshot?.asset)}
              />
            </div>
            {builderMode === 'redeem' && baseSnapshot && baseSnapshot.borrowShares === 0n && baseSnapshot.collateral === 0n ? (
              <div className="warning">The connected account has no position on this market.</div>
            ) : null}
            {snapshotError ? <div className="warning">{snapshotError}</div> : null}
            {vaultError ? <div className="warning">{vaultError}</div> : null}
          </section>

          {/* ── Plan ── */}
          <section className="panel panel--wide" id="plan">
            <div className="panel__heading">
              <div className="panel__heading-left">
                <span className="step-num">4</span>
                <h2>Build Plan</h2>
              </div>
              <span className="pill">
                {builderMode === 'redeem' ? 'Flash-loan exit' : 'Leveraged deposit'}
              </span>
            </div>

            {/* Mode toggle */}
            <div className="mode-tabs">
              <button
                className={`mode-tab ${builderMode === 'redeem' ? 'mode-tab--active' : ''}`}
                onClick={() => setBuilderMode('redeem')}
                type="button"
              >
                Redeem / Exit
              </button>
              <button
                className={`mode-tab ${builderMode === 'deposit' ? 'mode-tab--active' : ''}`}
                onClick={() => setBuilderMode('deposit')}
                type="button"
              >
                Deposit / Leverage
              </button>
            </div>

            {builderMode === 'redeem' ? (
              /* ── REDEEM MODE ── */
              <div className="two-col">
                {/* Repay input */}
                <TextField
                  label={baseSnapshot ? `Repay amount (${baseSnapshot.loanTokenSymbol}, empty = full)` : 'Repay amount (empty = full repay)'}
                  value={repayAssets}
                  onChange={setRepayAssets}
                />

                {/* Withdraw collateral input */}
                <TextField
                  label={baseSnapshot ? `Withdraw collateral (${baseSnapshot.collateralTokenSymbol}, empty = full)` : 'Withdraw collateral (empty = full)'}
                  value={withdrawCollateralAssets}
                  onChange={setWithdrawCollateralAssets}
                />

                <label className="field field--span-2">
                  <span>Flash source</span>
                  <select value={redeemFlashAssetKind} onChange={(event) => setRedeemFlashAssetKind(event.target.value as RedeemFlashAssetKind)}>
                    <option value="loan-token">
                      {baseSnapshot ? `Borrow ${baseSnapshot.loanTokenSymbol}` : 'Borrow loan token'}
                    </option>
                    <option value="vault-shares">
                      {baseSnapshot ? `Borrow ${baseSnapshot.collateralTokenSymbol} shares, then unwrap` : 'Borrow ERC-4626 shares, then unwrap'}
                    </option>
                  </select>
                </label>

                {/* Quick fill buttons */}
                <div className="field field--span-2">
                  <span>Quick fill</span>
                  <div className="actions">
                    <button
                      className="ghost-button"
                      type="button"
                      disabled={!baseSnapshot}
                      onClick={() => {
                        setRepayAssets(baseSnapshot ? formatUnits(baseSnapshot.estimatedFullRepayAssets, baseSnapshot.loanTokenDecimals) : '')
                        setWithdrawCollateralAssets(baseSnapshot ? formatUnits(baseSnapshot.collateral, baseSnapshot.collateralTokenDecimals) : '')
                      }}
                    >Full exit</button>
                    <button
                      className="ghost-button"
                      type="button"
                      disabled={!baseSnapshot}
                      onClick={() => setRepayAssets(baseSnapshot ? formatUnits(baseSnapshot.estimatedFullRepayAssets, baseSnapshot.loanTokenDecimals) : '')}
                    >Full repay</button>
                    <button
                      className="ghost-button"
                      type="button"
                      disabled={!baseSnapshot || redeemSizing.maxSafeWithdrawAfterRepay == null}
                      onClick={() => {
                        if (baseSnapshot && redeemSizing.maxSafeWithdrawAfterRepay != null) {
                          setWithdrawCollateralAssets(formatUnits(redeemSizing.maxSafeWithdrawAfterRepay, baseSnapshot.collateralTokenDecimals))
                        }
                      }}
                    >Max safe withdraw</button>
                    <button
                      className="ghost-button"
                      type="button"
                      disabled={!baseSnapshot}
                      onClick={() => { setRepayAssets(''); setWithdrawCollateralAssets('') }}
                    >Clear</button>
                  </div>
                </div>

                {/* Auto-computed plan stats */}
                <div className="wallet-grid field--span-2">
                  <Stat label="Flash source" value={redeemFlashAssetKind} />
                  <Stat
                    label="Auto flash loan"
                    value={baseSnapshot
                      ? `${formatUnits(redeemSizing.resolvedFlashAssets, redeemSizing.resolvedFlashAssetDecimals)} ${redeemSizing.resolvedFlashAssetSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Loan token from flash"
                    value={baseSnapshot
                      ? `${formatUnits(redeemSizing.resolvedFlashLoanTokenAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat label="Repay mode" value={redeemSizing.resolvedRepayMode} />
                  <Stat
                    label="LTV after"
                    value={redeemSizing.ltvAfter != null ? formatWadPercent(redeemSizing.ltvAfter) : (baseSnapshot ? 'Full exit' : '—')}
                  />
                  <Stat
                    label="Health after"
                    value={redeemSizing.healthAfter != null ? formatFactor(redeemSizing.healthAfter) : (baseSnapshot ? 'Full exit' : '—')}
                  />
                  <Stat
                    label="Max safe withdraw (at current repay)"
                    value={redeemSizing.maxSafeWithdrawAfterRepay != null && baseSnapshot
                      ? `${formatUnits(redeemSizing.maxSafeWithdrawAfterRepay, baseSnapshot.collateralTokenDecimals)} ${baseSnapshot.collateralTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Max flash loan available"
                    value={baseSnapshot
                      ? `${formatUnits(redeemSizing.maxFlashAssetsAvailable, redeemSizing.resolvedFlashAssetDecimals)} ${redeemSizing.resolvedFlashAssetSymbol}`
                      : '—'}
                  />
                </div>

                <TextField label="Redeem slippage (bps)" value={redeemSlippageBps} onChange={setRedeemSlippageBps} />
                <TextField label="Flash buffer (bps)" value={flashBufferBps} onChange={setFlashBufferBps} />
                <TextField label="Auth deadline (min)" value={authorizationDeadlineMinutes} onChange={setAuthorizationDeadlineMinutes} />
                <label className="field--toggle">
                  <span>Auto revoke Morpho authorization</span>
                  <label className="toggle">
                    <input checked={autoRevoke} onChange={(event) => setAutoRevoke(event.target.checked)} type="checkbox" />
                    <span className="toggle__track"><span className="toggle__thumb" /></span>
                  </label>
                </label>

                {redeemSizing.error ? <div className="warning field--span-2">{redeemSizing.error}</div> : null}

                <div className="note field--span-2">
                  <p><strong>Callback sequence.</strong> Authorize <code>GeneralAdapter1</code>, flash-loan either the loan token or the ERC-4626 shares, repay Morpho debt, withdraw collateral, redeem ERC-4626 vault shares into loan token, optionally wrap loan token back into shares for flash repayment, sweep leftover, optionally revoke authorization.</p>
                  <p><strong>Inputs.</strong> Enter how much debt to repay and how much collateral to withdraw. Leave a field empty to use the full amount. The flash helper is auto-sized from the repay amount plus your buffer.</p>
                  <p><strong>Loop mode.</strong> When flash liquidity is below the full debt, the builder automatically caps flash assets and adds multi-leg loop iterations in a single callback.</p>
                </div>
              </div>
            ) : (
              /* ── DEPOSIT MODE ── */
              <div className="two-col">
                <label className="field field--span-2">
                  <span>Flash source</span>
                  <select
                    value={depositFlashAssetKind}
                    onChange={(event) => {
                      setDepositFlashAssetKind(event.target.value as DepositFlashAssetKind)
                      setDepositFlashLoanAssets('')
                    }}
                  >
                    <option value="loan-token">
                      {baseSnapshot ? `Borrow ${baseSnapshot.loanTokenSymbol}` : 'Borrow loan token'}
                    </option>
                    <option value="vault-shares">
                      {baseSnapshot ? `Borrow ${baseSnapshot.collateralTokenSymbol} shares` : 'Borrow ERC-4626 shares'}
                    </option>
                  </select>
                </label>

                <TextField
                  label={`Final deposit amount${baseSnapshot ? ` (${baseSnapshot.loanTokenSymbol})` : ''}`}
                  value={depositFinalAmount}
                  onChange={setDepositFinalAmount}
                />
                <TextField label="Final borrow amount" value={depositFinalBorrowAmount} onChange={setDepositFinalBorrowAmount} />
                <TextField
                  label={baseSnapshot ? `Wallet ${baseSnapshot.loanTokenSymbol} usage (helper)` : 'Wallet loan-token usage (helper)'}
                  value={depositWalletAssets}
                  onChange={setDepositWalletAssets}
                />
                <TextField
                  label={
                    depositFlashAssetKind === 'vault-shares'
                      ? baseSnapshot
                        ? `Flash ${baseSnapshot.collateralTokenSymbol} shares (helper)`
                        : 'Flash vault shares (helper)'
                      : 'Flash loan size (helper)'
                  }
                  value={depositFlashLoanAssets}
                  onChange={setDepositFlashLoanAssets}
                />
                <TextField label="Deposit slippage (bps)" value={depositSlippageBps} onChange={setDepositSlippageBps} />
                <TextField label="Max LTV after (%)" value={maxLtvAfter} onChange={setMaxLtvAfter} />
                <TextField label="Min health after (x)" value={minHealthAfter} onChange={setMinHealthAfter} />

                <div className="wallet-grid field--span-2">
                  <Stat label="Flash source" value={depositFlashAssetKind} />
                  <Stat
                    label="Deposit route"
                    value={
                      baseSnapshot && activeDepositAssetRoute
                        ? describeDepositAssetRoute({
                            route: activeDepositAssetRoute,
                            loanTokenSymbol: baseSnapshot.loanTokenSymbol,
                            vaultAssetSymbol: activeDepositAssetSymbol,
                            vaultSymbol: baseSnapshot.collateralTokenSymbol,
                          })
                        : '—'
                    }
                  />
                  <Stat
                    label="Vault asset"
                    value={vaultSnapshot?.asset ? `${activeDepositAssetSymbol} (${vaultSnapshot.asset})` : '—'}
                  />
                  <Stat
                    label="Wallet loan balance"
                    value={baseSnapshot
                      ? `${formatUnits(baseSnapshot.walletLoanTokenBalance, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Wallet allowance"
                    value={baseSnapshot
                      ? `${formatUnits(baseSnapshot.walletLoanTokenAllowanceToAdapter, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Solved wallet use"
                    value={activeDepositSizing && baseSnapshot
                      ? `${formatUnits(activeDepositSizing.walletAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Solved flash helper"
                    value={activeDepositSizing
                      ? `${formatUnits(activeDepositSizing.flashAssets, activeDepositSizing.flashAssetDecimals)} ${activeDepositSizing.flashAssetSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Solved final borrow"
                    value={activeDepositSizing && baseSnapshot
                      ? `${formatUnits(activeDepositSizing.targetBorrowAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Loan token needed for routed deposit"
                    value={activeDepositSizing && baseSnapshot
                      ? `${formatUnits(activeDepositSizing.requiredLoanTokenForDeposit, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Flash collateral contribution"
                    value={activeDepositSizing && baseSnapshot
                      ? `${formatUnits(activeDepositSizing.flashLoanCollateralAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Flash repayment at callback end"
                    value={activeDepositSizing && baseSnapshot
                      ? `${formatUnits(activeDepositSizing.flashLoanRepaymentAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Max flash available"
                    value={activeDepositSizing
                      ? `${formatUnits(activeDepositSizing.maxFlashAssetsAvailable, activeDepositSizing.flashAssetDecimals)} ${activeDepositSizing.flashAssetSymbol}`
                      : '—'}
                  />
                </div>

                <div className="wallet-grid field--span-2">
                  <Stat
                    label="Max final borrow @ current flash"
                    value={depositConstraintPreview.result && baseSnapshot
                      ? `${formatUnits(depositConstraintPreview.result.maxTargetBorrowAssetsAtCurrentFlash, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label={depositFlashAssetKind === 'vault-shares' ? 'Executable flash helper @ current target' : 'Max flash @ current target'}
                    value={depositConstraintPreview.result && activeDepositSizing
                      ? `${formatUnits(depositConstraintPreview.result.maxFlashAssetsAtCurrentTarget, activeDepositSizing.flashAssetDecimals)} ${activeDepositSizing.flashAssetSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Safe borrow cap after deposit"
                    value={depositConstraintPreview.result && baseSnapshot
                      ? `${formatUnits(depositConstraintPreview.result.maxSafeBorrowAfterInitialDeposit, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Market borrow liquidity"
                    value={depositConstraintPreview.result && baseSnapshot
                      ? `${formatUnits(depositConstraintPreview.result.marketBorrowLiquidityAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                  <Stat
                    label="Callback borrow liquidity after flash"
                    value={depositConstraintPreview.result && baseSnapshot
                      ? `${formatUnits(depositConstraintPreview.result.callbackBorrowLiquidityAfterFlash, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`
                      : '—'}
                  />
                </div>

                <div className="actions field--span-2">
                  <button
                    className="ghost-button"
                    onClick={() => {
                      setDepositWalletAssets('')
                      setDepositFlashLoanAssets('')
                    }}
                    type="button"
                  >
                    Auto size helpers
                  </button>
                  <button className="ghost-button" onClick={applyWalletBalance} type="button" disabled={!baseSnapshot}>Use wallet balance</button>
                  <button className="ghost-button" onClick={applyMaxFlashLoan} type="button" disabled={!baseSnapshot}>
                    {depositFlashAssetKind === 'vault-shares' ? 'Max share flash' : 'Max flash loan'}
                  </button>
                  <button
                    className="ghost-button"
                    onClick={approveLoanToken}
                    type="button"
                    disabled={!walletClient || !baseSnapshot || (resolvedDepositSizing.result?.walletAssets ?? 0n) <= 0n}
                  >
                    Approve exact amount
                  </button>
                </div>

                <TextField label="Auth deadline (min)" value={authorizationDeadlineMinutes} onChange={setAuthorizationDeadlineMinutes} />
                <label className="field--toggle">
                  <span>Auto revoke Morpho authorization</span>
                  <label className="toggle">
                    <input checked={autoRevoke} onChange={(event) => setAutoRevoke(event.target.checked)} type="checkbox" />
                    <span className="toggle__track"><span className="toggle__thumb" /></span>
                  </label>
                </label>

                {resolvedDepositSizing.error ? <div className="warning field--span-2">{resolvedDepositSizing.error}</div> : null}
                {resolvedDepositStrategy.error ? <div className="warning field--span-2">{resolvedDepositStrategy.error}</div> : null}
                {depositConstraintPreview.error ? <div className="warning field--span-2">{depositConstraintPreview.error}</div> : null}
                {activeDepositStrategy?.autoAdjustedFlashAssets && activeDepositStrategy.autoAdjustmentMessage ? (
                  <div className="warning field--span-2">{activeDepositStrategy.autoAdjustmentMessage}</div>
                ) : null}
                {depositConstraintPreview.result && resolvedDepositSizing.result && !activeDepositStrategy?.autoAdjustedFlashAssets && resolvedDepositSizing.result.targetBorrowAssets > depositConstraintPreview.result.maxTargetBorrowAssetsAtCurrentFlash ? (
                  <div className="warning field--span-2">
                    {`Current final borrow target exceeds the current flash-size limit. Max allowed final borrow at this flash size is ${formatUnits(
                      depositConstraintPreview.result.maxTargetBorrowAssetsAtCurrentFlash,
                      baseSnapshot!.loanTokenDecimals,
                    )} ${baseSnapshot!.loanTokenSymbol}.`}
                  </div>
                ) : null}
                {depositConstraintPreview.result && resolvedDepositSizing.result && !activeDepositStrategy?.autoAdjustedFlashAssets && resolvedDepositSizing.result.flashAssets > depositConstraintPreview.result.maxFlashAssetsAtCurrentTarget ? (
                  <div className="warning field--span-2">
                    {depositFlashAssetKind === 'vault-shares'
                      ? `Current wrapped-share flash helper exceeds the executable range at this borrow target. Executable helper at this target is ${formatUnits(
                          depositConstraintPreview.result.maxFlashAssetsAtCurrentTarget,
                          resolvedDepositSizing.result.flashAssetDecimals,
                        )} ${resolvedDepositSizing.result.flashAssetSymbol}.`
                      : `Current flash size exceeds the current borrow-target limit. Max allowed flash at this target is ${formatUnits(
                          depositConstraintPreview.result.maxFlashAssetsAtCurrentTarget,
                          baseSnapshot!.loanTokenDecimals,
                        )} ${baseSnapshot!.loanTokenSymbol}.`}
                  </div>
                ) : null}

                <div className="note field--span-2">
                  <p><strong>Callback sequence.</strong> The app optionally pulls wallet loan tokens, flash-loans either the loan token or the vault shares, routes each deposit leg into the vault asset, deposits into ERC-4626, supplies vault shares as Morpho collateral, borrows against collateral, optionally mints exact vault shares back for wrapped-share flash repayment, sweeps remainder back to wallet, and optionally revokes authorization.</p>
                  <p><strong>Inputs.</strong> <em>Final deposit amount</em> is the final vault-asset-equivalent collateral target. <em>Final borrow amount</em> and wallet usage stay in the Morpho loan token. In wrapped-share flash mode, the flash helper is entered in vault-share units, not loan-token units.</p>
                  <p><strong>Loop fallback.</strong> Loan-token flash mode can auto-shrink flash and switch to repeated deposit → supply collateral → borrow loop legs when callback borrow liquidity is tight. Wrapped-share flash mode currently stays on the direct route, but it can now shrink an oversized share helper down to the largest executable value within the current request range.</p>
                  <p><strong>Allowance.</strong> Deposit mode needs an ERC20 approval on the loan token for <code>GeneralAdapter1</code> when the solved wallet usage is greater than zero.</p>
                  {activeDepositAssetRoute?.kind === 'psm' ? (
                    <p><strong>PSM route.</strong> The bundle routes each deposit leg as {baseSnapshot ? describeDepositAssetRoute({
                      route: activeDepositAssetRoute,
                      loanTokenSymbol: baseSnapshot.loanTokenSymbol,
                      vaultAssetSymbol: activeDepositAssetSymbol,
                      vaultSymbol: baseSnapshot.collateralTokenSymbol,
                    }) : 'Loan token -> LitePSM -> vault asset -> vault shares'}. Borrow loops stay in the loan token and are converted again before each subsequent deposit leg.</p>
                  ) : null}
                </div>
              </div>
            )}
          </section>

          {/* ── Expected Effect ── */}
          <section className="panel" id="effect">
            <div className="panel__heading">
              <h2>Expected Effect</h2>
              <span className="pill pill--soft">Local simulation</span>
            </div>

            {builderMode === 'deposit' ? (
              <div className="wallet-grid">
                <Stat label="Flash source" value={depositFlashAssetKind} />
                <Stat label="Wallet used" value={depositPreview ? `${formatUnits(depositPreview.walletAssetsIn, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                <Stat
                  label="Flash helper"
                  value={depositPreview && activeDepositSizing
                    ? `${formatUnits(depositPreview.flashAssets, activeDepositSizing.flashAssetDecimals)} ${activeDepositSizing.flashAssetSymbol}`.trim()
                    : '—'}
                />
                <Stat
                  label="Flash collateral"
                  value={depositPreview ? `${formatUnits(depositPreview.flashLoanCollateralAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'}
                />
                <Stat
                  label="Flash repayment"
                  value={depositPreview ? `${formatUnits(depositPreview.flashLoanRepaymentAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'}
                />
                <Stat label="Loop legs" value={depositPreview ? String(depositPreview.iterationCount) : '—'} />
                <Stat label="Final borrow target" value={depositPreview ? `${formatUnits(depositPreview.targetBorrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Final deposit" value={depositPreview && baseSnapshot ? `${formatUnits(depositPreview.totalDepositAssets, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol}`.trim() : '—'} />
                <Stat label="Supplied collateral" value={depositPreview ? `${formatUnits(depositPreview.suppliedCollateralAssets, Number(collateralTokenDecimals))} ${baseSnapshot?.collateralTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Added borrow" value={depositPreview ? `${formatUnits(depositPreview.additionalBorrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Final borrow" value={depositPreview ? `${formatUnits(depositPreview.finalBorrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Net wallet out" value={depositPreview ? `${formatUnits(depositPreview.netLoanTokenOut, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Borrow after" value={depositPreview ? `${formatUnits(depositPreview.finalPosition.borrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Collateral after" value={depositPreview ? `${formatUnits(depositPreview.finalPosition.collateral, Number(collateralTokenDecimals))} ${baseSnapshot?.collateralTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="LTV after" value={depositPreview ? formatWadPercent(depositPreview.finalPosition.ltv) : '—'} />
                <Stat label="Health after" value={depositPreview ? formatFactor(depositPreview.finalPosition.healthFactor) : '—'} />
                <Stat label="Borrow APY after" value={depositPreview ? formatPercent(depositPreview.finalPosition.market.borrowApy) : '—'} />
                <Stat label="Utilization after" value={depositPreview ? formatWadPercent(depositPreview.finalPosition.market.utilization) : '—'} />
              </div>
            ) : (
              <div className="wallet-grid">
                <Stat label="Flash source" value={redeemFlashAssetKind} />
                <Stat
                  label="Flash helper"
                  value={baseSnapshot
                    ? `${formatUnits(redeemSizing.resolvedFlashAssets, redeemSizing.resolvedFlashAssetDecimals)} ${redeemSizing.resolvedFlashAssetSymbol}`.trim()
                    : '—'}
                />
                <Stat label="Repay used" value={redeemPreview ? `${formatUnits(redeemPreview.repayAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Requested withdraw" value={redeemPreview ? `${formatUnits(redeemPreview.requestedWithdrawCollateral, Number(collateralTokenDecimals))} ${baseSnapshot?.collateralTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Max safe withdraw" value={redeemPreview?.maxSafeWithdrawAfterRepay != null ? `${formatUnits(redeemPreview.maxSafeWithdrawAfterRepay, Number(collateralTokenDecimals))} ${baseSnapshot?.collateralTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Loop legs" value={redeemPreview?.usedLoop ? String(redeemPreview.loopIterations ?? 0) : '1'} />
                <Stat label="Borrow after" value={redeemPreview?.afterWithdrawPosition ? `${formatUnits(redeemPreview.afterWithdrawPosition.borrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : redeemPreview ? `${formatUnits(redeemPreview.afterRepayPosition.borrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="Collateral after" value={redeemPreview?.afterWithdrawPosition ? `${formatUnits(redeemPreview.afterWithdrawPosition.collateral, Number(collateralTokenDecimals))} ${baseSnapshot?.collateralTokenSymbol || ''}`.trim() : redeemPreview ? `${formatUnits(redeemPreview.afterRepayPosition.collateral, Number(collateralTokenDecimals))} ${baseSnapshot?.collateralTokenSymbol || ''}`.trim() : '—'} />
                <Stat label="LTV after" value={redeemPreview?.afterWithdrawPosition ? formatWadPercent(redeemPreview.afterWithdrawPosition.ltv) : redeemPreview ? formatWadPercent(redeemPreview.afterRepayPosition.ltv) : '—'} />
                <Stat label="Health after" value={redeemPreview?.afterWithdrawPosition ? formatFactor(redeemPreview.afterWithdrawPosition.healthFactor) : redeemPreview ? formatFactor(redeemPreview.afterRepayPosition.healthFactor) : '—'} />
                <Stat label="Borrow APY after" value={redeemPreview ? formatPercent(redeemPreview.afterRepayPosition.market.borrowApy) : '—'} />
                <Stat label="Utilization after" value={redeemPreview ? formatWadPercent(redeemPreview.afterRepayPosition.market.utilization) : '—'} />
              </div>
            )}
            {redeemPreview?.withdrawError ? <div className="warning">{redeemPreview.withdrawError}</div> : null}
            {depositPreview?.message ? <div className="warning">{depositPreview.message}</div> : null}
            {depositPreview?.loopEnabled ? (
              <div className="note" style={{ marginTop: 16 }}>
                <p><strong>Loop process.</strong> The builder could not satisfy the target with a single deposit, supply, and borrow leg, so it switched to repeated deposit, supply collateral, and borrow legs inside the same flash-loan callback.</p>
                {depositPreview.iterations.map((iteration) => (
                  <p key={iteration.index}>
                    {`Leg ${iteration.index + 1}: deposit ${formatUnits(requiredLoanTokenForDepositAssetOut({ route: activeDepositAssetRoute ?? undefined, depositAssetAmount: iteration.depositAssets }), Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}, borrow ${formatUnits(iteration.borrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}, callback balance after leg ${formatUnits(iteration.loanTokenBalanceAfter, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}.`}
                  </p>
                ))}
              </div>
            ) : null}
          </section>

          {/* ── Preview & Send ── */}
          <section className="panel" id="preview">
            <div className="panel__heading">
              <div className="panel__heading-left">
                <span className="step-num">5</span>
                <h2>Sign &amp; Send</h2>
              </div>
              <span className="pill pill--soft">Dry build</span>
            </div>

            <div className="wallet-grid">
              {builderMode === 'deposit' ? (
                <>
                  <Stat label="Final deposit" value={previewAmount != null ? `${formatUnits(previewAmount, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                  <Stat label="Supplied collateral" value={previewShares != null ? `${formatUnits(previewShares, Number(collateralTokenDecimals))} ${baseSnapshot?.collateralTokenSymbol || ''}`.trim() : '—'} />
                  <Stat label="Final borrow target" value={draft.targetBorrowAssets != null ? `${formatUnits(draft.targetBorrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                  <Stat label="Estimated added borrow" value={previewExpectedBorrowAssets != null ? `${formatUnits(previewExpectedBorrowAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                  <Stat label="Net wallet out" value={previewEstimatedNetAssets != null ? `${formatUnits(previewEstimatedNetAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                </>
              ) : (
                <>
                  <Stat label="Withdraw shares" value={previewShares != null ? `${formatUnits(previewShares, Number(collateralTokenDecimals))} ${baseSnapshot?.collateralTokenSymbol || ''}`.trim() : '—'} />
                  <Stat label="Preview redeem" value={previewAmount != null ? `${formatUnits(previewAmount, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                  <Stat label="Estimated repay" value={previewExpectedRepayAssets != null ? `${formatUnits(previewExpectedRepayAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                  <Stat label="Estimated net out" value={previewEstimatedNetAssets != null ? `${formatUnits(previewEstimatedNetAssets, Number(loanTokenDecimals))} ${baseSnapshot?.loanTokenSymbol || ''}`.trim() : '—'} />
                </>
              )}
            </div>

            {draft.error ? <div className="warning">{draft.error}</div> : null}
            {draft.warnings.map((w: string) => <div className="warning" key={w}>{w}</div>)}

            <div className="actions" style={{ marginTop: 16 }}>
              <button
                className="primary-button"
                onClick={sendBundle}
                type="button"
                disabled={!publicClient || !walletClient || !account || Boolean(draft.error) || sendingBundle}
              >
                {sendingBundle ? 'Signing + sending…' : `Sign and send ${builderMode === 'redeem' ? 'redeem' : 'deposit'} tx`}
              </button>
            </div>
          </section>

          {/* ── Payloads ── */}
          <section className="panel panel--wide" id="payloads">
            <div className="panel__heading">
              <h2>Payloads</h2>
              <span className="pill">Builder output</span>
            </div>
            <PayloadBlock label="Unsigned actions" value={actionJson} helper="Bundler3 actions that will be encoded on send. Null Morpho authorization signatures are requested from the wallet immediately before submission." />
            <PayloadBlock label="Authorization typed data" value={lastTypedDataJson || typedDataJson} helper="The wallet signs these EIP-712 messages off-chain. With auto-revoke enabled there are two signatures: authorize then revoke." />
            <PayloadBlock label="Signed transaction request" value={lastSignedRequestJson} helper="After signatures are collected, this is the single standard Ethereum transaction submitted to Bundler3." />
          </section>

        </div>
      </main>
    </div>
  )
}

function Stat(props: { label: string; value: string; monospace?: boolean }) {
  return (
    <div className="stat">
      <span className="stat__label">{props.label}</span>
      <span className={props.monospace ? 'stat__value stat__value--mono' : 'stat__value'}>{props.value}</span>
    </div>
  )
}

function TextField(props: {
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input disabled={props.disabled} value={props.value} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  )
}

function PayloadBlock(props: { label: string; value: string; helper: string }) {
  return (
    <label className="field payload">
      <span>{props.label}</span>
      <p className="payload__helper">{props.helper}</p>
      <textarea readOnly value={props.value} rows={12} />
    </label>
  )
}
