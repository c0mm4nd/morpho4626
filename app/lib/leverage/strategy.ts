import { formatUnits, type Address } from 'viem'
import {
  buildMorphoBundlerDepositPlan,
  type DepositFlashAssetKind,
  type MorphoBundlerDepositAssetRoute,
  requiredLoanTokenForDepositAssetOut,
} from '../../../sdk/morphoBundlerOfficial.js'
import { type BaseSnapshot, type ResolvedDepositSizing, type ResolvedDepositStrategy } from './types'
import { buildDepositPlanWithPreview } from './preview'

export function scaleWrappedFlashQuote(parameters: {
  baseShares: bigint
  baseCollateralAssets: bigint
  baseRepaymentAssets: bigint
  shares: bigint
}) {
  if (parameters.shares <= 0n) {
    return {
      flashLoanCollateralAssets: 0n,
      flashLoanRepaymentAssets: 0n,
    }
  }
  if (parameters.baseShares <= 0n) {
    throw new Error('Base wrapped-share flash quote is missing.')
  }

  // Keep the adjusted quote conservative: underestimate collateral value and overestimate re-mint cost.
  const flashLoanCollateralAssets =
    (parameters.baseCollateralAssets * parameters.shares) / parameters.baseShares
  const flashLoanRepaymentAssets =
    (parameters.baseRepaymentAssets * parameters.shares + parameters.baseShares - 1n) / parameters.baseShares

  return {
    flashLoanCollateralAssets,
    flashLoanRepaymentAssets,
  }
}

export function withAdjustedDepositFlashSizing(parameters: {
  sizing: ResolvedDepositSizing
  flashAssets: bigint
  route?: MorphoBundlerDepositAssetRoute
}) {
  if (parameters.sizing.flashAssetKind !== 'vault-shares') {
    return {
      ...parameters.sizing,
      flashAssets: parameters.flashAssets,
    }
  }

  const scaledQuote = scaleWrappedFlashQuote({
    baseShares: parameters.sizing.flashAssets,
    baseCollateralAssets: parameters.sizing.flashLoanCollateralAssets,
    baseRepaymentAssets: parameters.sizing.flashLoanRepaymentAssets,
    shares: parameters.flashAssets,
  })
  const remainingDepositAssets =
    parameters.sizing.totalDepositAssets > scaledQuote.flashLoanCollateralAssets
      ? parameters.sizing.totalDepositAssets - scaledQuote.flashLoanCollateralAssets
      : 0n

  return {
    ...parameters.sizing,
    flashAssets: parameters.flashAssets,
    flashLoanCollateralAssets: scaledQuote.flashLoanCollateralAssets,
    flashLoanRepaymentAssets: scaledQuote.flashLoanRepaymentAssets,
    requiredLoanTokenForDeposit: requiredLoanTokenForDepositAssetOut({
      route: parameters.route,
      depositAssetAmount: remainingDepositAssets,
    }),
  }
}

export function isExecutableDepositPlan(parameters: {
  route?: MorphoBundlerDepositAssetRoute
  flashAssets: bigint
  summary: Awaited<ReturnType<typeof buildMorphoBundlerDepositPlan>>['summary']
}) {
  if (!parameters.route || parameters.route.kind !== 'psm') return true
  if (parameters.flashAssets > 0n) return true
  return !parameters.summary.iterations.slice(1).some((iteration) => iteration.depositAssets > 0n)
}

export function findAdjustedDepositFlashPlan(parameters: {
  chainId: number
  account: Address
  snapshot: BaseSnapshot
  vault: Address
  depositAssetRoute?: MorphoBundlerDepositAssetRoute
  requestedSizing: ResolvedDepositSizing
  previewDepositShares: bigint
  depositSlippageBps: bigint
  authorizationDeadline: bigint
  autoRevoke: boolean
  minimumFlashSample?: bigint
  searchUpper?: bigint
}): {
  flashAssets: bigint
  plan: Awaited<ReturnType<typeof buildMorphoBundlerDepositPlan>>
} | null {
  let searchUpper = parameters.searchUpper ?? parameters.requestedSizing.flashAssets
  const minimumFlashSample =
    parameters.minimumFlashSample ?? (parameters.requestedSizing.walletAssets > 0n ? 0n : 1n)
  let evaluateFlashAssets: (flashAssets: bigint) => Awaited<ReturnType<typeof buildMorphoBundlerDepositPlan>>

  if (parameters.requestedSizing.flashAssetKind === 'vault-shares') {
    if (
      parameters.requestedSizing.flashAssets <= 0n ||
      parameters.requestedSizing.flashLoanCollateralAssets <= 0n ||
      parameters.requestedSizing.flashLoanRepaymentAssets <= 0n
    ) {
      return null
    }

    const maxFlashByDepositTarget =
      parameters.requestedSizing.flashLoanCollateralAssets > 0n
        ? (parameters.requestedSizing.totalDepositAssets * parameters.requestedSizing.flashAssets) /
          parameters.requestedSizing.flashLoanCollateralAssets
        : 0n

    if (searchUpper > parameters.snapshot.maxWrappedFlashLoanShares) {
      searchUpper = parameters.snapshot.maxWrappedFlashLoanShares
    }
    if (searchUpper > maxFlashByDepositTarget) {
      searchUpper = maxFlashByDepositTarget
    }
    if (searchUpper <= 0n || searchUpper < minimumFlashSample) {
      return null
    }

    evaluateFlashAssets = (flashAssets: bigint) => {
      const candidateSizing = withAdjustedDepositFlashSizing({
        sizing: parameters.requestedSizing,
        flashAssets,
        route: parameters.depositAssetRoute,
      })

      return buildDepositPlanWithPreview({
        chainId: parameters.chainId,
        account: parameters.account,
        snapshot: parameters.snapshot,
        vault: parameters.vault,
        depositAssetRoute: parameters.depositAssetRoute,
        flashAssetKind: candidateSizing.flashAssetKind,
        walletAssetsValue: candidateSizing.walletAssets,
        flashAssetsValue: candidateSizing.flashAssets,
        flashLoanCollateralAssets: candidateSizing.flashLoanCollateralAssets,
        flashLoanRepaymentAssets: candidateSizing.flashLoanRepaymentAssets,
        targetDepositAssetsValue: candidateSizing.totalDepositAssets,
        targetBorrowAssetsValue: candidateSizing.targetBorrowAssets,
        previewDepositShares: parameters.previewDepositShares,
        depositSlippageBps: parameters.depositSlippageBps,
        authorizationDeadline: parameters.authorizationDeadline,
        autoRevoke: parameters.autoRevoke,
      })
    }
  } else {
    const additionalBorrowTarget =
      parameters.requestedSizing.targetBorrowAssets > parameters.snapshot.borrowAssets
        ? parameters.requestedSizing.targetBorrowAssets - parameters.snapshot.borrowAssets
        : 0n
    const requiredLoanTokenForDeposit = requiredLoanTokenForDepositAssetOut({
      route: parameters.depositAssetRoute,
      depositAssetAmount: parameters.requestedSizing.totalDepositAssets,
    })

    if (searchUpper <= 0n) {
      searchUpper = requiredLoanTokenForDeposit
    }
    if (searchUpper > parameters.snapshot.maxFlashLoanAssets) {
      searchUpper = parameters.snapshot.maxFlashLoanAssets
    }
    if (searchUpper > requiredLoanTokenForDeposit) {
      searchUpper = requiredLoanTokenForDeposit
    }
    if (searchUpper > additionalBorrowTarget) {
      searchUpper = additionalBorrowTarget
    }
    if (searchUpper <= 0n || searchUpper < minimumFlashSample) {
      return null
    }

    evaluateFlashAssets = (flashAssets: bigint) =>
      buildDepositPlanWithPreview({
        chainId: parameters.chainId,
        account: parameters.account,
        snapshot: parameters.snapshot,
        vault: parameters.vault,
        depositAssetRoute: parameters.depositAssetRoute,
        flashAssetKind: parameters.requestedSizing.flashAssetKind,
        walletAssetsValue: parameters.requestedSizing.walletAssets,
        flashAssetsValue: flashAssets,
        flashLoanCollateralAssets: parameters.requestedSizing.flashLoanCollateralAssets,
        flashLoanRepaymentAssets: parameters.requestedSizing.flashLoanRepaymentAssets,
        targetDepositAssetsValue: parameters.requestedSizing.totalDepositAssets,
        targetBorrowAssetsValue: parameters.requestedSizing.targetBorrowAssets,
        previewDepositShares: parameters.previewDepositShares,
        depositSlippageBps: parameters.depositSlippageBps,
        authorizationDeadline: parameters.authorizationDeadline,
        autoRevoke: parameters.autoRevoke,
      })
  }
  const sampleCount = 24n
  const samples = new Set<string>([minimumFlashSample.toString(), searchUpper.toString()])
  for (let index = 1n; index < sampleCount; index += 1n) {
    samples.add(((searchUpper * index) / sampleCount).toString())
  }

  const evaluations = [...samples]
    .map((value) => BigInt(value))
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((flashAssets) => ({
      flashAssets,
      plan: evaluateFlashAssets(flashAssets),
    }))

  let bestFeasible: { flashAssets: bigint; plan: Awaited<ReturnType<typeof buildMorphoBundlerDepositPlan>> } | null = null
  let firstInfeasibleAbove: bigint | null = null

  for (const evaluation of evaluations) {
    if (
      evaluation.plan.summary.completed &&
      isExecutableDepositPlan({
        route: parameters.depositAssetRoute,
        flashAssets: evaluation.flashAssets,
        summary: evaluation.plan.summary,
      })
    ) {
      bestFeasible = evaluation
      continue
    }
    if (bestFeasible && evaluation.flashAssets > bestFeasible.flashAssets) {
      firstInfeasibleAbove = evaluation.flashAssets
      break
    }
  }

  if (!bestFeasible) {
    return null
  }

  if (firstInfeasibleAbove == null || firstInfeasibleAbove <= bestFeasible.flashAssets) {
    return bestFeasible
  }

  let low = bestFeasible.flashAssets
  let high = firstInfeasibleAbove

  for (let index = 0; index < 24 && low + 1n < high; index += 1) {
    const mid = low + (high - low) / 2n
    const candidatePlan = evaluateFlashAssets(mid)
    if (
      candidatePlan.summary.completed &&
      isExecutableDepositPlan({
        route: parameters.depositAssetRoute,
        flashAssets: mid,
        summary: candidatePlan.summary,
      })
    ) {
      bestFeasible = {
        flashAssets: mid,
        plan: candidatePlan,
      }
      low = mid
    } else {
      high = mid
    }
  }

  return bestFeasible
}

export function resolveDepositStrategy(parameters: {
  chainId: number
  account: Address
  snapshot: BaseSnapshot
  vault: Address
  depositAssetRoute?: MorphoBundlerDepositAssetRoute
  flashAssetKind: DepositFlashAssetKind
  requestedSizing: ResolvedDepositSizing
  previewDepositShares: bigint
  depositSlippageBps: bigint
  authorizationDeadline: bigint
  autoRevoke: boolean
}): ResolvedDepositStrategy {
  let requestedPlan: Awaited<ReturnType<typeof buildMorphoBundlerDepositPlan>> | null = null
  let requestedPlanError = ''

  try {
    requestedPlan = buildDepositPlanWithPreview({
      chainId: parameters.chainId,
      account: parameters.account,
      snapshot: parameters.snapshot,
      vault: parameters.vault,
      depositAssetRoute: parameters.depositAssetRoute,
      flashAssetKind: parameters.requestedSizing.flashAssetKind,
      walletAssetsValue: parameters.requestedSizing.walletAssets,
      flashAssetsValue: parameters.requestedSizing.flashAssets,
      flashLoanCollateralAssets: parameters.requestedSizing.flashLoanCollateralAssets,
      flashLoanRepaymentAssets: parameters.requestedSizing.flashLoanRepaymentAssets,
      targetDepositAssetsValue: parameters.requestedSizing.totalDepositAssets,
      targetBorrowAssetsValue: parameters.requestedSizing.targetBorrowAssets,
      previewDepositShares: parameters.previewDepositShares,
      depositSlippageBps: parameters.depositSlippageBps,
      authorizationDeadline: parameters.authorizationDeadline,
      autoRevoke: parameters.autoRevoke,
    })
  } catch (error) {
    requestedPlanError = error instanceof Error ? error.message : 'Failed to build the requested leverage path.'
  }

  const requestedPlanExecutable =
    requestedPlan != null &&
    isExecutableDepositPlan({
      route: parameters.depositAssetRoute,
      flashAssets: parameters.requestedSizing.flashAssets,
      summary: requestedPlan.summary,
    })

  if (requestedPlan?.summary.completed && requestedPlanExecutable) {
    return {
      requestedSizing: parameters.requestedSizing,
      solvedSizing: parameters.requestedSizing,
      requestedPlan,
      solvedPlan: requestedPlan,
      autoAdjustedFlashAssets: false,
    }
  }

  if (requestedPlan?.summary.completed && !requestedPlanExecutable) {
    requestedPlanError =
      'PSM-routed deposit loops that redeposit borrowed loan tokens require positive flash assets so the PSM conversions can execute inside the Morpho flash-loan callback.'
  }

  const adjustedFlashPlan = findAdjustedDepositFlashPlan({
    ...parameters,
    minimumFlashSample:
      parameters.depositAssetRoute?.kind === 'psm' && requestedPlan?.summary.completed && !requestedPlanExecutable
        ? 1n
        : undefined,
  })
  if (!adjustedFlashPlan) {
    if (!requestedPlan || !requestedPlanExecutable) {
      throw new Error(requestedPlanError || 'The deposit builder could not reach the requested target.')
    }

    return {
      requestedSizing: parameters.requestedSizing,
      solvedSizing: parameters.requestedSizing,
      requestedPlan,
      solvedPlan: requestedPlan,
      autoAdjustedFlashAssets: false,
    }
  }

  const solvedSizing = withAdjustedDepositFlashSizing({
    sizing: parameters.requestedSizing,
    flashAssets: adjustedFlashPlan.flashAssets,
    route: parameters.depositAssetRoute,
  })

  return {
    requestedSizing: parameters.requestedSizing,
    solvedSizing,
    requestedPlan: requestedPlan ?? adjustedFlashPlan.plan,
    solvedPlan: adjustedFlashPlan.plan,
    autoAdjustedFlashAssets: adjustedFlashPlan.flashAssets !== parameters.requestedSizing.flashAssets,
    autoAdjustmentMessage:
      adjustedFlashPlan.flashAssets !== parameters.requestedSizing.flashAssets
        ? requestedPlan
          ? parameters.requestedSizing.flashAssetKind === 'vault-shares'
            ? `Requested wrapped-share flash helper ${formatUnits(parameters.requestedSizing.flashAssets, parameters.requestedSizing.flashAssetDecimals)} ${parameters.requestedSizing.flashAssetSymbol} is not executable at the requested final deposit and borrow target. Solver reduced it to ${formatUnits(
                adjustedFlashPlan.flashAssets,
                parameters.requestedSizing.flashAssetDecimals,
              )} ${parameters.requestedSizing.flashAssetSymbol}.`
            : `Requested flash helper ${formatUnits(parameters.requestedSizing.flashAssets, parameters.snapshot.loanTokenDecimals)} ${parameters.snapshot.loanTokenSymbol} would leave only ${formatUnits(
                requestedPlan.summary.callbackBorrowLiquidityAfterFlash,
                parameters.snapshot.loanTokenDecimals,
              )} ${parameters.snapshot.loanTokenSymbol} of callback borrow liquidity. Solver reduced flash to ${formatUnits(
                adjustedFlashPlan.flashAssets,
                parameters.snapshot.loanTokenDecimals,
              )} ${parameters.snapshot.loanTokenSymbol} and will use ${adjustedFlashPlan.plan.summary.iterationCount} loop leg(s) to reach the requested final deposit and final borrow.`
          : parameters.requestedSizing.flashAssetKind === 'vault-shares'
            ? `Requested wrapped-share flash helper ${formatUnits(parameters.requestedSizing.flashAssets, parameters.requestedSizing.flashAssetDecimals)} ${parameters.requestedSizing.flashAssetSymbol} exceeds the current executable range. Solver reduced it to ${formatUnits(
                adjustedFlashPlan.flashAssets,
                parameters.requestedSizing.flashAssetDecimals,
              )} ${parameters.requestedSizing.flashAssetSymbol}.`
            : `Requested flash helper ${formatUnits(parameters.requestedSizing.flashAssets, parameters.snapshot.loanTokenDecimals)} ${parameters.snapshot.loanTokenSymbol} exceeds the current executable range. Solver reduced flash to ${formatUnits(
                adjustedFlashPlan.flashAssets,
                parameters.snapshot.loanTokenDecimals,
              )} ${parameters.snapshot.loanTokenSymbol} and will use ${adjustedFlashPlan.plan.summary.iterationCount} loop leg(s) to reach the requested final deposit and final borrow.`
        : undefined,
  }
}
