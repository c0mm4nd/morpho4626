import { type Address } from 'viem'
import {
  buildMorphoBundlerDepositPlan,
  buildMorphoBundlerRedeemPlan,
  computeMaxSharePriceE27,
  computeMinSharePriceE27,
  type RedeemFlashAssetKind,
  type MarketParams,
  type MorphoBundlerDepositPlan,
  type DepositFlashAssetKind,
  type MorphoBundlerDepositAssetRoute,
  type MorphoBundlerRedeemPlan,
  type RepayMode,
} from '../../../sdk/morphoBundlerOfficial.js'
import { buildPsmAwareDepositActions, type BundlerExecutionPlan } from './depositFunding'
import { type ResolvedDepositStrategy, type BaseSnapshot, type RedeemExecutionPreview, type DepositExecutionPreview } from './types'

export function buildDepositPlanWithPreview(parameters: {
  chainId: number
  account: Address
  snapshot: BaseSnapshot
  vault: Address
  depositAssetRoute?: MorphoBundlerDepositAssetRoute
  flashAssetKind?: DepositFlashAssetKind
  walletAssetsValue: bigint
  flashAssetsValue: bigint
  flashLoanCollateralAssets?: bigint
  flashLoanRepaymentAssets?: bigint
  targetDepositAssetsValue: bigint
  targetBorrowAssetsValue: bigint
  previewDepositShares: bigint
  depositSlippageBps: bigint
  authorizationDeadline: bigint
  autoRevoke: boolean
}) {
  const maxVaultSharePriceE27 = computeMaxSharePriceE27({
    assets: parameters.targetDepositAssetsValue,
    previewShares: parameters.previewDepositShares,
    slippageBps: parameters.depositSlippageBps,
  })
  const flashLoanMaxSharePriceE27 =
    parameters.flashAssetKind === 'vault-shares' &&
    parameters.flashAssetsValue > 0n &&
    (parameters.flashLoanRepaymentAssets ?? 0n) > 0n
      ? computeMaxSharePriceE27({
          assets: parameters.flashLoanRepaymentAssets ?? 0n,
          previewShares: parameters.flashAssetsValue,
          slippageBps: parameters.depositSlippageBps,
        })
      : undefined

  return buildMorphoBundlerDepositPlan({
    chainId: parameters.chainId,
    account: parameters.account,
    marketParams: parameters.snapshot.marketParams,
    vault: parameters.vault,
    depositAssetRoute: parameters.depositAssetRoute,
    flashAssetKind: parameters.flashAssetKind,
    flashLoanLiquidityAssets: parameters.snapshot.maxFlashLoanAssets,
    flashLoanLiquidityShares:
      parameters.flashAssetKind === 'vault-shares' ? parameters.snapshot.maxWrappedFlashLoanShares : undefined,
    marketBorrowLiquidityAssets: parameters.snapshot.marketBorrowLiquidityAssets,
    walletAssets: parameters.walletAssetsValue,
    flashAssets: parameters.flashAssetsValue,
    flashLoanCollateralAssets: parameters.flashLoanCollateralAssets,
    flashLoanRepaymentAssets: parameters.flashLoanRepaymentAssets,
    flashLoanMaxSharePriceE27,
    targetDepositAssets: parameters.targetDepositAssetsValue,
    targetBorrowAssets: parameters.targetBorrowAssetsValue,
    maxVaultSharePriceE27,
    borrowSlippageBps: parameters.depositSlippageBps,
    authorizationNonce: parameters.snapshot.morphoNonce,
    authorizationDeadline: parameters.authorizationDeadline,
    autoRevoke: parameters.autoRevoke,
    skipInitialAuthorization: parameters.snapshot.isBundlerAuthorized,
    accrualPosition: parameters.snapshot.accrualPosition,
    previewDepositShares: parameters.previewDepositShares,
  })
}

export function buildRedeemExecutionPlan(parameters: {
  plan: MorphoBundlerRedeemPlan
}): BundlerExecutionPlan<MorphoBundlerRedeemPlan> {
  return {
    ...parameters.plan,
    actions: [...parameters.plan.actions],
  }
}

export function simulateRedeemExecutionPreview(parameters: {
  snapshot: BaseSnapshot
  repayMode: RepayMode
  repayAssets: bigint
  requestedWithdrawCollateral: bigint
  loopSummary?: Awaited<ReturnType<typeof buildMorphoBundlerRedeemPlan>>['loop']
}): RedeemExecutionPreview {
  if (parameters.loopSummary?.enabled) {
    return {
      kind: 'redeem',
      repayAssets: parameters.loopSummary.totalRepayAssets,
      repayShares: parameters.snapshot.borrowShares - parameters.loopSummary.finalPosition.borrowShares,
      requestedWithdrawCollateral: parameters.loopSummary.totalWithdrawCollateralAssets,
      maxSafeWithdrawAfterRepay: parameters.loopSummary.completed
        ? parameters.requestedWithdrawCollateral
        : parameters.loopSummary.totalWithdrawCollateralAssets,
      afterRepayPosition: parameters.loopSummary.finalPosition,
      afterWithdrawPosition: parameters.loopSummary.finalPosition,
      withdrawError: parameters.loopSummary.completed ? null : parameters.loopSummary.message ?? 'Loop did not complete.',
      loopIterations: parameters.loopSummary.iterationCount,
      netLoanTokenOut: parameters.loopSummary.netLoanTokenOut,
      usedLoop: true,
    }
  }

  const repayResult =
    parameters.repayMode === 'full-shares'
      ? parameters.snapshot.accrualPosition.repay(0n, parameters.snapshot.borrowShares)
      : parameters.snapshot.accrualPosition.repay(parameters.repayAssets, 0n)

  const afterRepayPosition = repayResult.position
  const maxSafeWithdrawAfterRepay = afterRepayPosition.withdrawableCollateral

  try {
    const afterWithdrawPosition = afterRepayPosition.withdrawCollateral(parameters.requestedWithdrawCollateral)
    return {
      kind: 'redeem',
      repayAssets: repayResult.assets,
      repayShares: repayResult.shares,
      requestedWithdrawCollateral: parameters.requestedWithdrawCollateral,
      maxSafeWithdrawAfterRepay,
      afterRepayPosition,
      afterWithdrawPosition,
      withdrawError: null,
      loopIterations: 1,
      usedLoop: false,
    }
  } catch (error) {
    return {
      kind: 'redeem',
      repayAssets: repayResult.assets,
      repayShares: repayResult.shares,
      requestedWithdrawCollateral: parameters.requestedWithdrawCollateral,
      maxSafeWithdrawAfterRepay,
      afterRepayPosition,
      afterWithdrawPosition: null,
      withdrawError: error instanceof Error ? error.message : 'Withdraw would leave the position unhealthy.',
      loopIterations: 1,
      usedLoop: false,
    }
  }
}

export function simulateDepositExecutionPreview(parameters: {
  summary: Awaited<ReturnType<typeof buildMorphoBundlerDepositPlan>>['summary']
  previewDepositShares: bigint
}): DepositExecutionPreview {
  return {
    kind: 'deposit',
    flashAssetKind: parameters.summary.flashAssetKind,
    walletAssetsIn: parameters.summary.walletAssetsIn,
    currentBorrowAssets: parameters.summary.currentBorrowAssets,
    targetDepositAssets: parameters.summary.targetDepositAssets,
    targetBorrowAssets: parameters.summary.targetBorrowAssets,
    flashAssets: parameters.summary.flashAssets,
    flashLoanCollateralAssets: parameters.summary.flashLoanCollateralAssets,
    flashLoanRepaymentAssets: parameters.summary.flashLoanRepaymentAssets,
    initialDepositAssets: parameters.summary.initialDepositAssets,
    totalDepositAssets: parameters.summary.totalDepositAssets,
    previewDepositShares: parameters.previewDepositShares,
    suppliedCollateralAssets: parameters.summary.suppliedCollateralAssets,
    additionalBorrowAssets: parameters.summary.additionalBorrowAssets,
    maxSafeBorrowAfterInitialDeposit: parameters.summary.maxSafeBorrowAfterInitialDeposit,
    callbackBorrowLiquidityAfterFlash: parameters.summary.callbackBorrowLiquidityAfterFlash,
    maxTargetBorrowAssetsAfterConstraints: parameters.summary.maxTargetBorrowAssetsAfterConstraints,
    finalBorrowAssets: parameters.summary.finalBorrowAssets,
    netLoanTokenOut: parameters.summary.netLoanTokenOut,
    finalPosition: parameters.summary.finalPosition,
    loopEnabled: parameters.summary.loopEnabled,
    iterationCount: parameters.summary.iterationCount,
    iterations: parameters.summary.iterations.map((iteration) => ({
      index: iteration.index,
      depositAssets: iteration.depositAssets,
      borrowAssets: iteration.borrowAssets,
      loanTokenBalanceAfter: iteration.loanTokenBalanceAfter,
    })),
    completed: parameters.summary.completed,
    message: parameters.summary.message,
  }
}

export function buildRedeemPlanWithPreview({
  chainId, account, marketParams, vault, baseSnapshot, withdrawShares,
  redeemFlashAssetKind, redeemFlashAssetsValue, flashLoanTokenAssets, flashRepaymentAssets,
  previewRedeemAssets, slippageBps, resolvedRepayMode, repayAssetsValue, authorizationDeadline, autoRevoke,
}: {
  chainId: number
  account: Address
  marketParams: MarketParams
  vault: Address
  baseSnapshot: BaseSnapshot
  withdrawShares: bigint
  redeemFlashAssetKind: RedeemFlashAssetKind
  redeemFlashAssetsValue: bigint
  flashLoanTokenAssets: bigint
  flashRepaymentAssets: bigint
  previewRedeemAssets: bigint
  slippageBps: bigint
  resolvedRepayMode: RepayMode
  repayAssetsValue?: bigint
  authorizationDeadline: bigint
  autoRevoke: boolean
}) {
  const minVaultSharePriceE27 = computeMinSharePriceE27({
    shares: withdrawShares,
    previewAssets: previewRedeemAssets,
    slippageBps,
  })
  const flashLoanMinSharePriceE27 =
    redeemFlashAssetKind === 'vault-shares' && redeemFlashAssetsValue > 0n
      ? computeMinSharePriceE27({
          shares: redeemFlashAssetsValue,
          previewAssets: flashLoanTokenAssets,
          slippageBps,
        })
      : undefined
  const flashLoanMaxSharePriceE27 =
    redeemFlashAssetKind === 'vault-shares' && redeemFlashAssetsValue > 0n
      ? computeMaxSharePriceE27({
          assets: flashRepaymentAssets,
          previewShares: redeemFlashAssetsValue,
          slippageBps,
        })
      : undefined

  const rawPlan = buildMorphoBundlerRedeemPlan({
    chainId,
    account,
    marketParams,
    vault,
    flashAssets: redeemFlashAssetsValue,
    flashAssetKind: redeemFlashAssetKind,
    flashLoanRedeemAssets:
      redeemFlashAssetKind === 'vault-shares'
        ? flashLoanTokenAssets
        : undefined,
    flashLoanRepaymentAssets:
      redeemFlashAssetKind === 'vault-shares'
        ? flashRepaymentAssets
        : undefined,
    flashLoanMinSharePriceE27,
    flashLoanMaxSharePriceE27,
    repayMode: resolvedRepayMode,
    repaySlippageBps: slippageBps,
    repayAssets: repayAssetsValue,
    withdrawCollateralAssets: withdrawShares,
    minVaultSharePriceE27,
    authorizationNonce: baseSnapshot.morphoNonce,
    authorizationDeadline,
    autoRevoke,
    skipInitialAuthorization: baseSnapshot.isBundlerAuthorized,
    accrualPosition: baseSnapshot.accrualPosition,
    previewRedeemAssets,
  })
  return { rawPlan, minVaultSharePriceE27 }
}

export function buildDepositExecutionPlan({
  chainId, account, marketParams, vault, depositStrategy, depositAssetRoute,
  previewDepositShares, slippageBps, autoRevoke,
}: {
  chainId: number
  account: Address
  marketParams: MarketParams
  vault: Address
  depositStrategy: ResolvedDepositStrategy
  depositAssetRoute: MorphoBundlerDepositAssetRoute
  previewDepositShares: bigint
  slippageBps: bigint
  autoRevoke: boolean
}) {
  const { walletAssets, flashAssets, totalDepositAssets } = depositStrategy.solvedSizing
  const { solvedPlan } = depositStrategy
  const maxVaultSharePriceE27 = computeMaxSharePriceE27({
    assets: totalDepositAssets, previewShares: previewDepositShares, slippageBps,
  })
  const plan: BundlerExecutionPlan<MorphoBundlerDepositPlan> = {
    ...solvedPlan,
    actions: depositAssetRoute.kind === 'direct'
      ? [...solvedPlan.actions]
      : buildPsmAwareDepositActions({
          chainId, account, marketParams, vault, walletAssets, flashAssets, maxVaultSharePriceE27, autoRevoke,
          authorization: solvedPlan.authorization,
          borrowSlippageBps: slippageBps,
          route: depositAssetRoute,
          iterations: solvedPlan.summary.iterations,
          bundleHasFlashCallback: flashAssets > 0n,
        }),
  }
  return { plan, maxVaultSharePriceE27 }
}
