import { AccrualPosition } from '@morpho-org/blue-sdk'
import { type MorphoBundlerDepositAssetRoute, requiredLoanTokenForDepositAssetOut } from '../../../sdk/morphoBundlerOfficial.js'
import {
  type BaseSnapshot,
  type DepositRiskConstraints,
  type DepositConstraintPreview,
  type ResolvedDepositStrategy,
} from './types'
import { minBigInt } from './utils'

export function hasDepositRiskConstraints(constraints: DepositRiskConstraints) {
  return constraints.maxLtvAfter != null || constraints.minHealthAfter != null
}

export function satisfiesDepositRiskConstraints(position: AccrualPosition, constraints: DepositRiskConstraints) {
  const positionLtv = position.ltv
  const positionHealthFactor = position.healthFactor

  if (constraints.maxLtvAfter != null && (positionLtv == null || positionLtv > constraints.maxLtvAfter)) {
    return false
  }
  if (
    constraints.minHealthAfter != null &&
    (positionHealthFactor == null || positionHealthFactor < constraints.minHealthAfter)
  ) {
    return false
  }
  return true
}

export function findMaxWithdrawForConstraints(parameters: {
  afterRepayPosition: AccrualPosition
  maxWithdraw: bigint
  riskConstraints: { maxLtvAfter?: bigint; minHealthAfter?: bigint }
}): bigint {
  const { afterRepayPosition, maxWithdraw, riskConstraints } = parameters

  if (!hasDepositRiskConstraints(riskConstraints)) return maxWithdraw
  if (maxWithdraw <= 0n) return 0n

  // 0 withdrawal check
  if (!satisfiesDepositRiskConstraints(afterRepayPosition, riskConstraints)) return 0n

  // Max withdrawal check
  try {
    const atMax = afterRepayPosition.withdrawCollateral(maxWithdraw)
    if (satisfiesDepositRiskConstraints(atMax, riskConstraints)) return maxWithdraw
  } catch { /* fall through to binary search */ }

  // Binary search
  let low = 0n
  let high = maxWithdraw
  let best = 0n

  for (let i = 0; i < 24 && low < high; i++) {
    const mid = low + (high - low + 1n) / 2n
    try {
      const pos = afterRepayPosition.withdrawCollateral(mid)
      if (satisfiesDepositRiskConstraints(pos, riskConstraints)) {
        best = mid
        low = mid
      } else {
        high = mid - 1n
      }
    } catch {
      high = mid - 1n
    }
  }

  return best
}

export function previewDepositConstraints(
  strategy: ResolvedDepositStrategy,
  baseSnapshot: BaseSnapshot,
  depositAssetRoute: MorphoBundlerDepositAssetRoute,
): DepositConstraintPreview {
  const { requestedSizing, requestedPlan: plan } = strategy
  const limits = {
    maxTargetBorrowAssetsAtCurrentFlash: plan.summary.maxTargetBorrowAssetsAfterConstraints,
    maxSafeBorrowAfterInitialDeposit: plan.summary.maxSafeBorrowAfterInitialDeposit,
    callbackBorrowLiquidityAfterFlash: plan.summary.callbackBorrowLiquidityAfterFlash,
    marketBorrowLiquidityAssets: baseSnapshot.marketBorrowLiquidityAssets,
  }
  if (requestedSizing.flashAssetKind === 'vault-shares') {
    return {
      ...limits,
      maxFlashAssetsAtCurrentTarget: strategy.autoAdjustedFlashAssets
        ? strategy.solvedSizing.flashAssets
        : requestedSizing.flashAssets,
    }
  }

  const currentBorrowAssets = baseSnapshot.borrowAssets
  const additionalBorrowTarget =
    requestedSizing.targetBorrowAssets > currentBorrowAssets
      ? requestedSizing.targetBorrowAssets - currentBorrowAssets
      : 0n
  const maxFlashByCallback =
    additionalBorrowTarget > baseSnapshot.marketBorrowLiquidityAssets || additionalBorrowTarget > baseSnapshot.maxFlashLoanAssets
      ? 0n
      : baseSnapshot.maxFlashLoanAssets - additionalBorrowTarget
  const maxFlashByRepayment = additionalBorrowTarget
  const maxFlashByDepositSize = requiredLoanTokenForDepositAssetOut({
    route: depositAssetRoute,
    depositAssetAmount: requestedSizing.totalDepositAssets,
  })
  const maxFlashAssetsAtCurrentTarget =
    requestedSizing.targetBorrowAssets > plan.summary.maxSafeBorrowAfterInitialDeposit
      ? 0n
      : minBigInt(
          minBigInt(maxFlashByCallback, maxFlashByRepayment),
          minBigInt(maxFlashByDepositSize, baseSnapshot.maxFlashLoanAssets),
        )

  return { ...limits, maxFlashAssetsAtCurrentTarget }
}
