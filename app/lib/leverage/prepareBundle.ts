import { formatUnits, type Address, type PublicClient, maxUint256 } from 'viem'
import type { DepositFlashAssetKind, RedeemFlashAssetKind } from '../../../sdk/morphoBundlerOfficial.js'
import type { BuilderMode } from './types'
import type { SupportedLitePsmRouteConfig } from './depositFunding'
import { fetchBaseSnapshot, fetchVaultSnapshot } from './snapshots'
import { buildDepositExecutionPlan, buildRedeemExecutionPlan, buildRedeemPlanWithPreview } from './preview'
import { resolveDepositStrategy } from './strategy'
import {
  resolveRequestedRedeemRepay, getRedeemFlashLoanTargetAssets, readWithdrawShares, resolveDepositSizing, clampFlashAssets,
} from './sizing'
import { parseMarketParams, parseOptionalMarketId, parseUnsignedInt, parseOptionalTokenAmount, parseBps, assertAddress } from './utils'

// Refresh balances, nonce, vault quotes and liquidity before asking for any signatures.
export async function prepareBundle({
  publicClient, account, chainId, marketIdInput,
  loanToken, collateralToken, oracle, irm,
  lltv, builderMode, repayAssets, flashBufferBps,
  authorizationDeadlineMinutes, withdrawAllCollateral, withdrawCollateralAssets, depositFlashAssetKind,
  depositFlashLoanAssets, vaultAddress, redeemFlashAssetKind, customLitePsmRoutes,
  depositWalletAssets, depositFinalAmount, depositFinalBorrowAmount, redeemSlippageBps,
  depositSlippageBps, autoRevoke, checkAllowance = true,
}: {
  publicClient: PublicClient
  account: Address
  chainId: number
  marketIdInput: string
  loanToken: string
  collateralToken: string
  oracle: string
  irm: string
  lltv: string
  builderMode: BuilderMode
  repayAssets: string
  flashBufferBps: string
  authorizationDeadlineMinutes: string
  withdrawAllCollateral: boolean
  withdrawCollateralAssets: string
  depositFlashAssetKind: DepositFlashAssetKind
  depositFlashLoanAssets: string
  vaultAddress: string
  redeemFlashAssetKind: RedeemFlashAssetKind
  customLitePsmRoutes: SupportedLitePsmRouteConfig[]
  depositWalletAssets: string
  depositFinalAmount: string
  depositFinalBorrowAmount: string
  redeemSlippageBps: string
  depositSlippageBps: string
  autoRevoke: boolean
  /** False for the pre-approval check: the approval for exactly `walletAssets` is sent after it. */
  checkAllowance?: boolean
}) {
  const requestedMarketParams = parseMarketParams({ loanToken, collateralToken, oracle, irm, lltv })
  const freshBaseSnapshot = await fetchBaseSnapshot({
    client: publicClient,
    account,
    marketId: parseOptionalMarketId(marketIdInput),
    marketParams: requestedMarketParams,
    chainId,
  })
  const marketParams = freshBaseSnapshot.marketParams
  const freshRedeemRepay =
    builderMode === 'redeem'
      ? resolveRequestedRedeemRepay({
          snapshot: freshBaseSnapshot,
          repayAssets,
        })
      : null
  const freshRedeemFlashTargetAssets =
    builderMode === 'redeem'
      ? getRedeemFlashLoanTargetAssets({
          snapshot: freshBaseSnapshot,
          repayAssets,
          flashBufferBps,
        })
      : 0n
  const authorizationDeadline =
    BigInt(Math.floor(Date.now() / 1000)) +
    BigInt(parseUnsignedInt(authorizationDeadlineMinutes, 'Authorization deadline')) * 60n

  const withdrawShares =
    builderMode === 'redeem'
      ? readWithdrawShares({
          withdrawAllCollateral,
          withdrawCollateralAssets,
          collateralTokenDecimals: String(freshBaseSnapshot.collateralTokenDecimals),
          collateralFromSnapshot: freshBaseSnapshot.collateral,
        })
      : 0n
  const freshDepositFlashTargetShares =
    builderMode === 'deposit' && depositFlashAssetKind === 'vault-shares'
      ? parseOptionalTokenAmount({
          value: depositFlashLoanAssets,
          label: 'Flash loan shares',
          decimals: freshBaseSnapshot.collateralTokenDecimals,
        }) ?? 0n
      : 0n

  const freshVaultMetadataSnapshot = await fetchVaultSnapshot({
    client: publicClient,
    vault: assertAddress(vaultAddress),
    shares: withdrawShares,
    assets: 0n,
    wrappedFlashLoanTargetAssets:
      builderMode === 'redeem' && redeemFlashAssetKind === 'vault-shares'
        ? freshRedeemFlashTargetAssets
        : 0n,
    wrappedFlashLoanTargetShares: freshDepositFlashTargetShares,
    maxWrappedFlashLoanShares:
      builderMode === 'redeem' || (builderMode === 'deposit' && depositFlashAssetKind === 'vault-shares')
        ? freshBaseSnapshot.maxWrappedFlashLoanShares
        : undefined,
    chainId,
    loanToken: freshBaseSnapshot.marketParams.loanToken,
    customLitePsmRoutes,
  })

  if (builderMode === 'redeem') {
    const freshVaultSnapshot = freshVaultMetadataSnapshot
    const wrapped = redeemFlashAssetKind === 'vault-shares'
    const freshRedeemFlashAssetsValue = wrapped
      ? freshVaultSnapshot.wrappedFlashLoanShares
      : clampFlashAssets(freshRedeemFlashTargetAssets, freshBaseSnapshot.maxFlashLoanAssets)
    const freshRedeemFlashLoanTokenAssets = wrapped
      ? freshVaultSnapshot.wrappedFlashLoanRedeemAssets
      : freshRedeemFlashAssetsValue
    const freshRedeemFlashRepaymentAssets = wrapped
      ? freshVaultSnapshot.wrappedFlashLoanRepaymentAssets
      : freshRedeemFlashAssetsValue
    const maxAvailableFlashAssets =
      wrapped
        ? freshBaseSnapshot.maxWrappedFlashLoanShares
        : freshBaseSnapshot.maxFlashLoanAssets
    const flashAssetDecimals =
      wrapped
        ? freshBaseSnapshot.collateralTokenDecimals
        : freshBaseSnapshot.loanTokenDecimals
    const flashAssetSymbol =
      wrapped
        ? freshBaseSnapshot.collateralTokenSymbol
        : freshBaseSnapshot.loanTokenSymbol

    if (freshRedeemFlashAssetsValue > maxAvailableFlashAssets) {
      throw new Error(
        `Requested flash assets exceed Morpho's available flash-loan liquidity. Max available is ${formatUnits(
          maxAvailableFlashAssets,
          flashAssetDecimals,
        )} ${flashAssetSymbol}.`,
      )
    }

    if (!freshVaultSnapshot.asset || freshVaultSnapshot.asset.toLowerCase() !== marketParams.loanToken.toLowerCase()) {
      throw new Error('Redeem currently supports only ERC-4626 vaults whose asset matches the Morpho loan token.')
    }
    if (assertAddress(vaultAddress).toLowerCase() !== marketParams.collateralToken.toLowerCase()) {
      throw new Error('Redeem requires the selected vault address to match the Morpho collateral token.')
    }
    if (!withdrawShares || withdrawShares <= 0n) {
      throw new Error('Withdraw collateral assets must be greater than zero.')
    }
    if (withdrawShares > freshBaseSnapshot.collateral) {
      throw new Error('Withdraw collateral assets exceed the current Morpho collateral balance.')
    }

    const repayAssetsValue =
      freshRedeemRepay?.repayMode === 'exact-assets'
        ? freshRedeemRepay.repayAssets
        : undefined
    const { rawPlan } = buildRedeemPlanWithPreview({
      chainId, account, marketParams, vault: assertAddress(vaultAddress), baseSnapshot: freshBaseSnapshot, withdrawShares,
      redeemFlashAssetKind, redeemFlashAssetsValue: freshRedeemFlashAssetsValue,
      flashLoanTokenAssets: freshRedeemFlashLoanTokenAssets, flashRepaymentAssets: freshRedeemFlashRepaymentAssets,
      previewRedeemAssets: freshVaultSnapshot.previewRedeemAssets, slippageBps: parseBps(redeemSlippageBps),
      resolvedRepayMode: freshRedeemRepay?.repayMode ?? 'full-shares', repayAssetsValue, authorizationDeadline, autoRevoke,
    })
    if (!rawPlan.loop.completed) {
      throw new Error(rawPlan.loop.message || 'The redeem plan could not complete the requested exit.')
    }
    return { plan: buildRedeemExecutionPlan({ plan: rawPlan }), freshBaseSnapshot, freshVaultSnapshot, walletAssets: 0n, finalBorrowAssets: undefined, additionalBorrowAssets: undefined }
  }

  const freshDepositRoute = freshVaultMetadataSnapshot.depositAssetRoute
  if (!freshDepositRoute || freshVaultMetadataSnapshot.assetDecimals == null) {
    throw new Error(
      `Deposit is not supported for vault asset ${freshVaultMetadataSnapshot.assetSymbol || freshVaultMetadataSnapshot.asset || 'unknown'} from ${freshBaseSnapshot.loanTokenSymbol}.`,
    )
  }

  // Amounts are sized exactly as the preview sizes them: as if the allowance were unlimited. The allowance
  // only decides whether an approval is needed (checked below); it must never shrink the wallet input and
  // silently replace it with flash loan + new debt.
  const sizingSnapshot = { ...freshBaseSnapshot, walletLoanTokenAllowanceToAdapter: maxUint256 }
  const freshDepositSizing = resolveDepositSizing({
    flashAssetKind: depositFlashAssetKind,
    walletAssets: depositWalletAssets,
    flashAssets: depositFlashLoanAssets,
    totalDepositAssets: depositFinalAmount,
    finalBorrowAssets: depositFinalBorrowAmount,
    depositAssetRoute: freshDepositRoute,
    snapshot: sizingSnapshot,
    vaultSnapshot: freshVaultMetadataSnapshot,
    loanTokenDecimals: freshBaseSnapshot.loanTokenDecimals,
    vaultAssetSymbol: freshVaultMetadataSnapshot.assetSymbol ?? 'Vault asset',
  })

  const freshVaultSnapshot = await fetchVaultSnapshot({
    client: publicClient,
    vault: assertAddress(vaultAddress),
    shares: 0n,
    assets: freshDepositSizing.totalDepositAssets,
    wrappedFlashLoanTargetShares:
      depositFlashAssetKind === 'vault-shares' ? freshDepositSizing.flashAssets : 0n,
    maxWrappedFlashLoanShares:
      depositFlashAssetKind === 'vault-shares' ? freshBaseSnapshot.maxWrappedFlashLoanShares : undefined,
    chainId,
    loanToken: freshBaseSnapshot.marketParams.loanToken,
    customLitePsmRoutes,
  })

  const depositStrategy = resolveDepositStrategy({
    chainId,
    account,
    snapshot: sizingSnapshot,
    vault: assertAddress(vaultAddress),
    depositAssetRoute: freshVaultSnapshot.depositAssetRoute ?? undefined,
    flashAssetKind: depositFlashAssetKind,
    requestedSizing: freshDepositSizing,
    previewDepositShares: freshVaultSnapshot.previewDepositShares,
    depositSlippageBps: parseBps(depositSlippageBps),
    authorizationDeadline,
    autoRevoke,
  })
  const solvedDepositSizing = depositStrategy.solvedSizing
  const walletAssetsValue = solvedDepositSizing.walletAssets
  const depositAssetRoute = freshVaultSnapshot.depositAssetRoute
  if (!depositAssetRoute) {
    throw new Error('Deposit route is not available on the refreshed snapshot.')
  }
  if (walletAssetsValue > freshBaseSnapshot.walletLoanTokenBalance) {
    throw new Error('Wallet loan-token usage exceeds the connected wallet balance.')
  }
  if (checkAllowance && walletAssetsValue > freshBaseSnapshot.walletLoanTokenAllowanceToAdapter) {
    throw new Error('The GeneralAdapter1 allowance no longer covers the wallet amount (it changed after the approval); review the preview and confirm again.')
  }
  if (!depositStrategy.solvedPlan.summary.completed) {
    throw new Error(depositStrategy.solvedPlan.summary.message || 'The deposit builder could not reach the requested target.')
  }

  const { plan } = buildDepositExecutionPlan({
    chainId, account, marketParams, vault: assertAddress(vaultAddress), depositStrategy, depositAssetRoute, autoRevoke,
    previewDepositShares: freshVaultSnapshot.previewDepositShares, slippageBps: parseBps(depositSlippageBps),
  })
  return { plan, freshBaseSnapshot, freshVaultSnapshot, walletAssets: walletAssetsValue, finalBorrowAssets: solvedDepositSizing.finalBorrowAssets,
    /** New debt this bundle takes on (final debt minus the debt accrued to now). */
    additionalBorrowAssets: solvedDepositSizing.finalBorrowAssets - freshBaseSnapshot.borrowAssets }
}
