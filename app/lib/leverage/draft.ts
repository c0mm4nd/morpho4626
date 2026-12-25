import { formatUnits } from 'viem'
import type { RedeemFlashAssetKind } from '../../../sdk/morphoBundlerOfficial.js'
import {
  type BuilderMode,
  type BaseSnapshot,
  type VaultSnapshot,
  type ResolvedDepositSizing,
  type ResolvedDepositStrategy,
  type DraftState,
} from './types'
import {
  parseMarketParams,
  describeDepositAssetRoute,
  parseUnsignedInt,
  parseBps,
  assertAddress,
} from './utils'
import {
  buildRedeemExecutionPlan,
  buildRedeemPlanWithPreview,
  buildDepositExecutionPlan,
  simulateRedeemExecutionPreview,
  simulateDepositExecutionPreview,
} from './preview'
import { readWithdrawShares, resolveRedeemSizing } from './sizing'

export function buildBundleDraft({
  account, authorizationDeadlineMinutes, autoRevoke, baseSnapshot,
  builderMode, chainId, collateralToken, collateralTokenDecimals,
  hasMorphoChain, depositSlippageBps, activeDepositSizing, activeDepositStrategy,
  resolvedDepositSizing, resolvedDepositStrategy, irm, isCurrentChainSupported,
  loanToken, lltv, morphoChainsError, oracle,
  redeemFlashAssetKind, redeemSlippageBps, redeemSizing, snapshotError,
  vaultAddress, vaultError, vaultSnapshot, withdrawAllCollateral,
  withdrawCollateralAssets,
  now,
}: {
  account: string
  authorizationDeadlineMinutes: string
  autoRevoke: boolean
  baseSnapshot: BaseSnapshot | null
  builderMode: BuilderMode
  chainId: number
  collateralToken: string
  collateralTokenDecimals: string
  hasMorphoChain: boolean
  depositSlippageBps: string
  activeDepositSizing: ResolvedDepositSizing | null
  activeDepositStrategy: ResolvedDepositStrategy | null
  resolvedDepositSizing: { error: string }
  resolvedDepositStrategy: { error: string }
  irm: string
  isCurrentChainSupported: boolean
  loanToken: string
  lltv: string
  morphoChainsError: string
  oracle: string
  redeemFlashAssetKind: RedeemFlashAssetKind
  redeemSlippageBps: string
  redeemSizing: ReturnType<typeof resolveRedeemSizing>
  snapshotError: string
  vaultAddress: string
  vaultError: string
  vaultSnapshot: VaultSnapshot | null
  withdrawAllCollateral: boolean
  withdrawCollateralAssets: string
  now: number
}): DraftState {
  try {
    if (!account) {
      return { error: 'Connect a wallet to build the bundle.', plan: null, warnings: [] }
    }
    if (!isCurrentChainSupported) {
      return {
        error: hasMorphoChain
          ? 'The current chain is not supported by the installed Morpho SDK.'
          : morphoChainsError || 'Switch to a Morpho-supported chain to build the bundle.',
        plan: null,
        warnings: [],
      }
    }
    if (!baseSnapshot) {
      return { error: snapshotError || 'Refresh the onchain snapshot first.', plan: null, warnings: [] }
    }
    if (builderMode === 'deposit' && resolvedDepositSizing.error) {
      return {
        error: resolvedDepositSizing.error,
        plan: null,
        warnings: [],
      }
    }
    if (builderMode === 'deposit' && resolvedDepositStrategy.error) {
      return {
        error: resolvedDepositStrategy.error,
        plan: null,
        warnings: [],
      }
    }
    if (!vaultSnapshot) {
      return { error: vaultError || 'Vault preview is not ready yet.', plan: null, warnings: [] }
    }

    const marketParams = parseMarketParams({ loanToken, collateralToken, oracle, irm, lltv })
    const vault = assertAddress(vaultAddress)
    const redeemVaultSnapshot = builderMode === 'redeem' ? vaultSnapshot : null
    const depositVaultSnapshot = builderMode === 'deposit' ? vaultSnapshot : null
    const redeemFlashAssetsValue = builderMode === 'redeem' ? redeemSizing.resolvedFlashAssets : 0n
    if (builderMode === 'redeem') {
      const maxAvailableFlashAssets =
        redeemFlashAssetKind === 'vault-shares'
          ? baseSnapshot.maxWrappedFlashLoanShares
          : baseSnapshot.maxFlashLoanAssets
      const flashAssetDecimals =
        redeemFlashAssetKind === 'vault-shares'
          ? baseSnapshot.collateralTokenDecimals
          : baseSnapshot.loanTokenDecimals
      const flashAssetSymbol =
        redeemFlashAssetKind === 'vault-shares'
          ? baseSnapshot.collateralTokenSymbol
          : baseSnapshot.loanTokenSymbol

      if (redeemFlashAssetsValue > maxAvailableFlashAssets) {
        throw new Error(
          `Requested flash assets exceed Morpho's available flash-loan liquidity. Max available is ${formatUnits(
            maxAvailableFlashAssets,
            flashAssetDecimals,
          )} ${flashAssetSymbol}.`,
        )
      }
    }
    const authorizationDeadline =
      BigInt(Math.floor(now / 1000)) +
      BigInt(parseUnsignedInt(authorizationDeadlineMinutes, 'Authorization deadline')) * 60n

    if (builderMode === 'redeem') {
      if (!redeemVaultSnapshot?.asset || redeemVaultSnapshot.asset.toLowerCase() !== marketParams.loanToken.toLowerCase()) {
        throw new Error('Redeem currently supports only ERC-4626 vaults whose asset matches the Morpho loan token.')
      }
      if (vault.toLowerCase() !== marketParams.collateralToken.toLowerCase()) {
        throw new Error('Redeem requires the selected vault address to match the Morpho collateral token.')
      }

      const resolvedRepayMode = redeemSizing.resolvedRepayMode
      const repayAssetsValue =
        resolvedRepayMode === 'exact-assets' ? redeemSizing.resolvedRepayAssets : undefined
      const withdrawShares = readWithdrawShares({
        withdrawAllCollateral,
        withdrawCollateralAssets,
        collateralTokenDecimals,
        collateralFromSnapshot: baseSnapshot.collateral,
      })

      if (!withdrawShares || withdrawShares <= 0n) {
        throw new Error('Withdraw collateral assets must be greater than zero.')
      }
      if (withdrawShares > baseSnapshot.collateral) {
        throw new Error('Withdraw collateral assets exceed the current Morpho collateral balance.')
      }

      const expectedRepayAssets = redeemSizing.resolvedRepayAssets
      const { rawPlan, minVaultSharePriceE27 } = buildRedeemPlanWithPreview({
        chainId, account: assertAddress(account), marketParams, vault, baseSnapshot, withdrawShares,
        redeemFlashAssetKind, redeemFlashAssetsValue, resolvedRepayMode, repayAssetsValue, authorizationDeadline, autoRevoke,
        previewRedeemAssets: redeemVaultSnapshot.previewRedeemAssets,
        flashLoanTokenAssets: redeemSizing.resolvedFlashLoanTokenAssets,
        flashRepaymentAssets: redeemSizing.resolvedFlashRepaymentAssets,
        slippageBps: parseBps(redeemSlippageBps),
      })
      const plan = buildRedeemExecutionPlan({ plan: rawPlan })
      const executionPreview = simulateRedeemExecutionPreview({
        snapshot: baseSnapshot,
        repayMode: resolvedRepayMode,
        repayAssets: expectedRepayAssets,
        requestedWithdrawCollateral: withdrawShares,
        loopSummary: rawPlan.loop,
      })

      if (executionPreview.withdrawError) {
        throw new Error(executionPreview.withdrawError)
      }
      if (
        !plan.loop.enabled &&
        withdrawAllCollateral &&
        executionPreview.maxSafeWithdrawAfterRepay != null &&
        executionPreview.maxSafeWithdrawAfterRepay < baseSnapshot.collateral
      ) {
        throw new Error(
          `Withdraw all collateral is not safe for this market. Max safe withdraw after repay is ${formatUnits(
            executionPreview.maxSafeWithdrawAfterRepay,
            baseSnapshot.collateralTokenDecimals,
          )} ${baseSnapshot.collateralTokenSymbol}.`,
        )
      }

      if (!rawPlan.loop.completed) {
        throw new Error(rawPlan.loop.message || 'The redeem plan could not complete the requested exit.')
      }

      const warnings: string[] = []
      if (resolvedRepayMode === 'full-shares' && redeemVaultSnapshot.previewRedeemAssets < expectedRepayAssets) {
        warnings.push('Previewed vault assets are below the current full-repay estimate. Increase the flash helper or re-check the position before sending.')
      }
      if (resolvedRepayMode === 'exact-assets' && redeemVaultSnapshot.previewRedeemAssets < expectedRepayAssets) {
        warnings.push('Previewed vault assets are below repayAssets. This bundle will likely revert.')
      }
      if (redeemFlashAssetKind === 'vault-shares') {
        warnings.push('Wrapped-share flash mode unwraps ERC-4626 shares to loan token at callback start, then deposits loan token back into the vault before callback exit to repay the wrapped flash principal.')
      }
      if (!autoRevoke) {
        warnings.push('Auto-revoke is disabled. GeneralAdapter1 will stay authorized on Morpho after the bundle succeeds.')
      } else if (baseSnapshot.isBundlerAuthorized) {
        warnings.push('GeneralAdapter1 is already authorized now. With auto-revoke enabled, the account will end the transaction deauthorized.')
      }
      if (rawPlan.loop.enabled) {
        warnings.push(`Flash-loan constrained market detected. Builder will use ${rawPlan.loop.iterationCount} loop leg(s) to finish the exit.`)
        warnings.push('Loop mode uses a conservative collateral buffer on each in-debt withdraw leg so the on-chain Morpho health check matches the local preview more closely.')
      }

      return {
        error: '',
        plan,
        warnings,
        authorizationDeadline,
        withdrawShares,
        minVaultSharePriceE27,
        expectedRepayAssets,
        previewAssets: redeemVaultSnapshot.previewRedeemAssets,
        previewShares: withdrawShares,
        estimatedNetAssets: rawPlan.loop.netLoanTokenOut,
        executionPreview,
      }
    }

    const depositSizing = activeDepositSizing
    const depositStrategy = activeDepositStrategy
    const depositAssetRoute = depositVaultSnapshot?.depositAssetRoute
    if (!depositSizing || !depositStrategy || !depositAssetRoute) {
      throw new Error('Deposit sizing is not ready yet.')
    }

    const walletAssetsValue = depositSizing.walletAssets
    const flashAssetsValue = depositSizing.flashAssets
    const targetBorrowAssetsValue = depositSizing.targetBorrowAssets
    const flashAssetLabel = `${depositSizing.flashAssetSymbol}`
    const depositRouteDescription = describeDepositAssetRoute({
      route: depositAssetRoute,
      loanTokenSymbol: baseSnapshot.loanTokenSymbol,
      vaultAssetSymbol: depositVaultSnapshot?.assetSymbol ?? 'Vault asset',
      vaultSymbol: baseSnapshot.collateralTokenSymbol,
    })

    if (walletAssetsValue > baseSnapshot.walletLoanTokenBalance) {
      throw new Error(
        `Wallet loan-token usage exceeds the connected wallet balance. Available balance is ${formatUnits(
          baseSnapshot.walletLoanTokenBalance,
          baseSnapshot.loanTokenDecimals,
        )} ${baseSnapshot.loanTokenSymbol}.`,
      )
    }
    if (walletAssetsValue > baseSnapshot.walletLoanTokenAllowanceToAdapter) {
      throw new Error(
        `Wallet loan-token usage exceeds the current GeneralAdapter1 allowance. Approve ${formatUnits(
          walletAssetsValue,
          baseSnapshot.loanTokenDecimals,
        )} ${baseSnapshot.loanTokenSymbol} first.`,
      )
    }

    const { plan, maxVaultSharePriceE27 } = buildDepositExecutionPlan({
      chainId, account: assertAddress(account), marketParams: baseSnapshot.marketParams, vault,
      depositStrategy, depositAssetRoute, autoRevoke,
      previewDepositShares: depositVaultSnapshot!.previewDepositShares,
      slippageBps: parseBps(depositSlippageBps),
    })
    const executionPreview = simulateDepositExecutionPreview({
      summary: depositStrategy.solvedPlan.summary,
      previewDepositShares: depositVaultSnapshot!.previewDepositShares,
    })
    if (!plan.summary.completed) {
      throw new Error(plan.summary.message || 'The deposit builder could not reach the requested borrow target.')
    }

    const warnings: string[] = []
    if (depositSizing.autoDerivedTotalDepositAssets) {
      warnings.push('Final deposit amount was derived from the wallet / flash helper inputs because the final deposit field is blank.')
    }
    if (depositSizing.flashAssetKind === 'vault-shares') {
      if (depositSizing.autoDerivedWalletAssets) {
        warnings.push('Blank wallet helper field was auto-sized from the requested routed deposit funding requirement and current wallet allowance.')
      }
      if (depositSizing.autoDerivedFlashAssets) {
        warnings.push('Blank wrapped-share flash helper is treated as zero. Enter vault-share units explicitly to use share flash on deposit.')
      }
    } else if (depositSizing.autoDerivedWalletAssets || depositSizing.autoDerivedFlashAssets) {
      warnings.push('Blank wallet / flash helper fields were auto-sized to satisfy the requested final deposit and final borrow amounts.')
    }
    if (depositStrategy.autoAdjustedFlashAssets && depositStrategy.autoAdjustmentMessage) {
      warnings.push(depositStrategy.autoAdjustmentMessage)
    }
    if (depositSizing.flashAssetKind === 'vault-shares') {
      warnings.push('Wrapped-share flash mode supplies flashed ERC-4626 shares as opening collateral, borrows against them, then mints exact shares back before callback exit to repay the flash principal.')
    }
    if (!autoRevoke) {
      warnings.push('Auto-revoke is disabled. GeneralAdapter1 will stay authorized on Morpho after the bundle succeeds.')
    } else if (baseSnapshot.isBundlerAuthorized) {
      warnings.push('GeneralAdapter1 is already authorized now. With auto-revoke enabled, the account will end the transaction deauthorized.')
    }
    if (plan.summary.loopEnabled) {
      warnings.push(
        `Deposit loop is enabled. The bundle will iterate ${plan.summary.iterationCount} leg(s) of ${depositAssetRoute.kind === 'psm' ? 'route through PSM -> deposit -> supply collateral -> borrow' : 'deposit -> supply collateral -> borrow'} until the target deposit and final borrow are reached.`,
      )
    } else if (flashAssetsValue > 0n) {
      warnings.push(
        depositSizing.flashAssetKind === 'vault-shares'
          ? `Wrapped-share leverage uses a single opening collateral supply and borrow path. Any loan-token borrow above the ${flashAssetLabel} flash repayment reserve is swept back to the wallet.`
          : 'Leverage deposit uses a single deposit -> supply collateral -> borrow leg. Any borrow above Flash assets is swept back to the wallet.',
      )
    }
    if (plan.summary.netLoanTokenOut > 0n) {
      warnings.push(
        `The bundle is expected to leave ${formatUnits(plan.summary.netLoanTokenOut, baseSnapshot.loanTokenDecimals)} ${baseSnapshot.loanTokenSymbol} liquid in the wallet after flash repayment.`,
      )
    }
    if (depositAssetRoute.kind === 'psm') {
      warnings.push(
        `Deposit route is ${depositRouteDescription}. Each routed deposit leg sells ${baseSnapshot.loanTokenSymbol} through LitePSM before calling ERC-4626 deposit.`,
      )
      warnings.push(
        `${baseSnapshot.loanTokenSymbol} is routed through LitePSM without a per-tx min-out guard. Re-check the PSM fee before signing if governance parameters changed.`,
      )
    }
    if (walletAssetsValue > 0n) {
      warnings.push('Deposit mode pulls loan tokens from the connected wallet. Keep the allowance scoped to the exact amount you intend to deposit.')
    }

    return {
      error: '',
      plan,
      warnings,
      authorizationDeadline,
      maxVaultSharePriceE27,
      expectedBorrowAssets: plan.summary.additionalBorrowAssets,
      targetBorrowAssets: targetBorrowAssetsValue,
      previewAssets: plan.summary.totalDepositAssets,
      previewShares: plan.summary.suppliedCollateralAssets,
      estimatedNetAssets: plan.summary.netLoanTokenOut,
      walletAssetsIn: walletAssetsValue,
      executionPreview,
    }
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : 'Failed to build the bundle draft.',
      plan: null,
      warnings: [],
    }
  }
}
