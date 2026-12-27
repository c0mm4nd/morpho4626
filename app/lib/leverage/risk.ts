import { AccrualPosition } from '@morpho-org/blue-sdk'
import { type MorphoBundlerDepositAssetRoute, requiredLoanTokenForDepositAssetOut } from '../../../sdk/morphoBundlerOfficial.js'
import {
  type BaseSnapshot,
  type DepositRiskConstraints,
  type DepositConstraintPreview,
  type ResolvedDepositStrategy,
} from './types'
import { checkOutcomes } from '../tx/outcomes'
import { minBigInt, parseOptionalFactorWad, parseOptionalPercentWad } from './utils'

type RiskInputs = { maxLtvAfter: string; minHealthAfter: string }

export function parseRiskLimits(form: RiskInputs): DepositRiskConstraints {
  return {
    maxLtvAfter: parseOptionalPercentWad(form.maxLtvAfter, 'Max LTV after'),
    minHealthAfter: parseOptionalFactorWad(form.minHealthAfter, 'Min health after'),
  }
}

// Use the plan's conservative final position for both directions, including partial repayments.
export function leverageRiskError(after: AccrualPosition | undefined, form: RiskInputs) {
  if (!after) return ''
  try {
    return satisfiesDepositRiskConstraints(after, parseRiskLimits(form)) ? '' : 'Result violates your risk limits.'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

type PositionAmounts = Pick<BaseSnapshot, 'borrowShares' | 'collateral'>

// Accrued interest changes debt assets without changing the user's shares.
export function checkConfirmedPosition(confirmed: PositionAmounts, fresh: PositionAmounts) {
  if (confirmed.borrowShares !== fresh.borrowShares || confirmed.collateral !== fresh.collateral) {
    throw new Error('Borrow shares or collateral changed. Review the new position and confirm again.')
  }
}

export function checkFreshLeverageRisk(health: bigint, after: AccrualPosition, form: RiskInputs) {
  // The shared 1 bp refresh tolerance must never relax an absolute user limit.
  const error = leverageRiskError(after, form)
  if (error) throw new Error(error)
  checkOutcomes({ health }, { health: after.healthFactor })
}

export function hasDepositRiskConstraints(constraints: DepositRiskConstraints) {
  return constraints.maxLtvAfter != null || constraints.minHealthAfter != null
}

export function satisfiesDepositRiskConstraints(position: AccrualPosition, constraints: DepositRiskConstraints) {
  // Blue returns null LTV for a debt-free position, including a full exit.
  if (position.borrowShares === 0n) return true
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
