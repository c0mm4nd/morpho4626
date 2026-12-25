import { type PublicClient, type Address } from 'viem'
import {
  buildMorphoBundlerDepositPlan,
  type MorphoBundlerDepositAssetRoute,
  quoteDepositAssetOutFromLoanToken,
} from '../../../sdk/morphoBundlerOfficial.js'
import { type SupportedLitePsmRouteConfig } from './depositFunding'
import {
  type BaseSnapshot,
  type DepositAutoLeveragePoint,
  type DepositRiskConstraints,
} from './types'
import {
  parseBps,
  parseOptionalPercentWad,
  parseOptionalFactorWad,
  assertAddress,
  absBigInt,
} from './utils'
import { hasDepositRiskConstraints, satisfiesDepositRiskConstraints } from './risk'
import { buildDepositPlanWithPreview } from './preview'
import { fetchVaultSnapshot } from './snapshots'

type SearchContext = {
  chainId: number
  account: Address
  baseSnapshot: BaseSnapshot
  vaultAddress: string
  activeDepositAssetRoute?: MorphoBundlerDepositAssetRoute
  depositSlippageBps: string
  autoRevoke: boolean
  maxLtvAfter: string
  minHealthAfter: string
  client: PublicClient
  customLitePsmRoutes: SupportedLitePsmRouteConfig[]
}

export async function buildFreshDepositPlan(context: SearchContext, parameters: {
  walletAssetsValue: bigint
  flashAssetsValue: bigint
  targetDepositAssetsValue: bigint
  targetBorrowAssetsValue: bigint
  authorizationDeadline?: bigint
}) {
  const { client, chainId, baseSnapshot, account, vaultAddress, depositSlippageBps, autoRevoke, customLitePsmRoutes } = context

  if (parameters.targetDepositAssetsValue <= 0n) {
    throw new Error('Target deposit assets must be greater than zero.')
  }

  const vault = assertAddress(vaultAddress)
  const vaultMetadata = await fetchVaultSnapshot({
    client,
    vault,
    shares: 0n,
    assets: 0n,
    chainId,
    loanToken: baseSnapshot.marketParams.loanToken,
    customLitePsmRoutes,
  })

  if (!vaultMetadata.depositAssetRoute) {
    throw new Error(
      `Deposit is not supported for vault asset ${vaultMetadata.assetSymbol || vaultMetadata.asset || 'unknown'} from ${baseSnapshot.loanTokenSymbol}.`,
    )
  }

  const vaultPreview = await fetchVaultSnapshot({
    client,
    vault,
    shares: 0n,
    assets: parameters.targetDepositAssetsValue,
    chainId,
    loanToken: baseSnapshot.marketParams.loanToken,
    customLitePsmRoutes,
  })

  const plan = buildDepositPlanWithPreview({
    chainId,
    account: assertAddress(account),
    snapshot: baseSnapshot,
    vault,
    depositAssetRoute: vaultPreview.depositAssetRoute ?? vaultMetadata.depositAssetRoute,
    walletAssetsValue: parameters.walletAssetsValue,
    flashAssetsValue: parameters.flashAssetsValue,
    targetDepositAssetsValue: parameters.targetDepositAssetsValue,
    targetBorrowAssetsValue: parameters.targetBorrowAssetsValue,
    previewDepositShares: vaultPreview.previewDepositShares,
    depositSlippageBps: parseBps(depositSlippageBps),
    authorizationDeadline: parameters.authorizationDeadline ?? 1n,
    autoRevoke,
  })

  return { plan, vaultPreview }
}

export async function computeDepositAutoLeveragePoints(
  context: SearchContext,
  parameters: { walletAssetsValue: bigint },
) {
  const { chainId, baseSnapshot, account, vaultAddress, activeDepositAssetRoute, depositSlippageBps, autoRevoke, maxLtvAfter, minHealthAfter } = context
  const vault = assertAddress(vaultAddress)
  const riskConstraints: DepositRiskConstraints = {
    maxLtvAfter: parseOptionalPercentWad(maxLtvAfter, 'Max LTV after'),
    minHealthAfter: parseOptionalFactorWad(minHealthAfter, 'Min health after'),
  }
  const points: DepositAutoLeveragePoint[] = []
  const appendPoint = (point: DepositAutoLeveragePoint | null) => {
    if (!point) return

    if (
      points.some(
        (currentPoint) =>
          currentPoint.flashAssets === point.flashAssets &&
          currentPoint.targetBorrowAssets === point.targetBorrowAssets &&
          currentPoint.totalDepositAssets === point.totalDepositAssets,
      )
    ) {
      return
    }

    points.push(point)
  }
  const resolveRiskBoundedTargetBorrowAssets = (riskSearch: {
    flashAssetsValue: bigint
    minimumTargetBorrowAssets: bigint
    maximumTargetBorrowAssets: bigint
    previewDepositShares: bigint
    minimumPlan: Awaited<ReturnType<typeof buildMorphoBundlerDepositPlan>>
  }) => {
    if (!hasDepositRiskConstraints(riskConstraints)) {
      return riskSearch.maximumTargetBorrowAssets
    }

    const buildPlanAtTarget = (targetBorrowAssetsValue: bigint) =>
      targetBorrowAssetsValue === riskSearch.minimumPlan.summary.targetBorrowAssets
        ? riskSearch.minimumPlan
        : buildDepositPlanWithPreview({
            chainId,
            account: assertAddress(account),
            snapshot: baseSnapshot,
            vault,
            depositAssetRoute: activeDepositAssetRoute ?? undefined,
            walletAssetsValue: parameters.walletAssetsValue,
            flashAssetsValue: riskSearch.flashAssetsValue,
            targetDepositAssetsValue: riskSearch.minimumPlan.summary.targetDepositAssets,
            targetBorrowAssetsValue,
            previewDepositShares: riskSearch.previewDepositShares,
            depositSlippageBps: parseBps(depositSlippageBps),
            authorizationDeadline: 1n,
            autoRevoke,
          })

    const minimumPlan = riskSearch.minimumPlan
    if (!satisfiesDepositRiskConstraints(minimumPlan.summary.finalPosition, riskConstraints)) {
      return null
    }

    const maximumPlan = buildPlanAtTarget(riskSearch.maximumTargetBorrowAssets)
    if (satisfiesDepositRiskConstraints(maximumPlan.summary.finalPosition, riskConstraints)) {
      return riskSearch.maximumTargetBorrowAssets
    }

    let low = riskSearch.minimumTargetBorrowAssets
    let high = riskSearch.maximumTargetBorrowAssets
    let bestTargetBorrowAssets = riskSearch.minimumTargetBorrowAssets

    for (let index = 0; index < 24 && low < high; index += 1) {
      const mid = low + (high - low + 1n) / 2n
      const candidatePlan = buildPlanAtTarget(mid)

      if (satisfiesDepositRiskConstraints(candidatePlan.summary.finalPosition, riskConstraints)) {
        bestTargetBorrowAssets = mid
        low = mid
      } else {
        high = mid - 1n
      }
    }

    return bestTargetBorrowAssets
  }
  const buildFlashRange = async (flashAssetsValue: bigint) => {
    const minimumTargetBorrowAssets = baseSnapshot.borrowAssets + flashAssetsValue
    const { plan, vaultPreview } = await buildFreshDepositPlan(context, {
      walletAssetsValue: parameters.walletAssetsValue,
      flashAssetsValue,
      targetDepositAssetsValue: quoteDepositAssetOutFromLoanToken({
        route: activeDepositAssetRoute ?? undefined,
        loanTokenAmount: parameters.walletAssetsValue + flashAssetsValue,
      }),
      targetBorrowAssetsValue: minimumTargetBorrowAssets,
    })

    if (plan.summary.maxTargetBorrowAssetsAfterConstraints < minimumTargetBorrowAssets) {
      return null
    }

    const maxTargetBorrowAssetsValue = plan.summary.maxTargetBorrowAssetsAfterConstraints
    const riskBoundedTargetBorrowAssetsValue = resolveRiskBoundedTargetBorrowAssets({
      flashAssetsValue,
      minimumTargetBorrowAssets,
      maximumTargetBorrowAssets: maxTargetBorrowAssetsValue,
      previewDepositShares: vaultPreview.previewDepositShares,
      minimumPlan: plan,
    })
    if (riskBoundedTargetBorrowAssetsValue == null) {
      return null
    }

    return {
      flashAssetsValue,
      minimumTargetBorrowAssets,
      maximumTargetBorrowAssets: riskBoundedTargetBorrowAssetsValue,
      previewDepositShares: vaultPreview.previewDepositShares,
      minimumPlan: plan,
    }
  }
  const buildPointFromTargetBorrowAssets = (pointBuild: {
    flashAssetsValue: bigint
    previewDepositShares: bigint
    minimumPlan: Awaited<ReturnType<typeof buildMorphoBundlerDepositPlan>>
    targetBorrowAssetsValue: bigint
  }): DepositAutoLeveragePoint => {
    const plan =
      pointBuild.targetBorrowAssetsValue === pointBuild.minimumPlan.summary.targetBorrowAssets
        ? pointBuild.minimumPlan
        : buildDepositPlanWithPreview({
            chainId,
            account: assertAddress(account),
            snapshot: baseSnapshot,
            vault,
            depositAssetRoute: activeDepositAssetRoute ?? undefined,
            walletAssetsValue: parameters.walletAssetsValue,
            flashAssetsValue: pointBuild.flashAssetsValue,
            targetDepositAssetsValue: pointBuild.minimumPlan.summary.targetDepositAssets,
            targetBorrowAssetsValue: pointBuild.targetBorrowAssetsValue,
            previewDepositShares: pointBuild.previewDepositShares,
            depositSlippageBps: parseBps(depositSlippageBps),
            authorizationDeadline: 1n,
            autoRevoke,
          })

    return {
      flashAssets: pointBuild.flashAssetsValue,
      targetBorrowAssets: plan.summary.targetBorrowAssets,
      totalDepositAssets: plan.summary.totalDepositAssets,
      utilizationAfter: plan.summary.finalPosition.market.utilization,
      previewDepositShares: pointBuild.previewDepositShares,
    }
  }
  const buildPointSeries = async (flashAssetsValue: bigint) => {
    const flashRange = await buildFlashRange(flashAssetsValue)
    if (!flashRange) return []

    const targetBorrowSamples = new Set<string>()
    const sampleCount = 20n
    targetBorrowSamples.add(flashRange.minimumTargetBorrowAssets.toString())
    targetBorrowSamples.add(flashRange.maximumTargetBorrowAssets.toString())

    if (flashRange.maximumTargetBorrowAssets > flashRange.minimumTargetBorrowAssets) {
      const delta = flashRange.maximumTargetBorrowAssets - flashRange.minimumTargetBorrowAssets
      for (let index = 1n; index < sampleCount; index += 1n) {
        targetBorrowSamples.add((flashRange.minimumTargetBorrowAssets + (delta * index) / sampleCount).toString())
      }
    }

    return [...targetBorrowSamples]
      .map((value) => BigInt(value))
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
      .map((targetBorrowAssetsValue) =>
        buildPointFromTargetBorrowAssets({
          flashAssetsValue,
          previewDepositShares: flashRange.previewDepositShares,
          minimumPlan: flashRange.minimumPlan,
          targetBorrowAssetsValue,
        }),
      )
  }

  if (parameters.walletAssetsValue <= 0n) {
    if (satisfiesDepositRiskConstraints(baseSnapshot.accrualPosition, riskConstraints)) {
      appendPoint({
        flashAssets: 0n,
        targetBorrowAssets: baseSnapshot.borrowAssets,
        totalDepositAssets: 0n,
        utilizationAfter: baseSnapshot.market.utilization,
        previewDepositShares: 0n,
      })
    }
  } else {
    for (const point of await buildPointSeries(0n)) {
      appendPoint(point)
    }
  }

  let bestFlashAssets = 0n
  let low = 0n
  let high = baseSnapshot.maxFlashLoanAssets

  for (let index = 0; index < 24 && low < high; index += 1) {
    const mid = low + (high - low + 1n) / 2n
    const minimumTargetBorrowAssets = baseSnapshot.borrowAssets + mid
    const candidate = await buildFreshDepositPlan(context, {
      walletAssetsValue: parameters.walletAssetsValue,
      flashAssetsValue: mid,
      targetDepositAssetsValue: quoteDepositAssetOutFromLoanToken({
        route: activeDepositAssetRoute ?? undefined,
        loanTokenAmount: parameters.walletAssetsValue + mid,
      }),
      targetBorrowAssetsValue: minimumTargetBorrowAssets,
    })

    if (candidate.plan.summary.maxTargetBorrowAssetsAfterConstraints >= minimumTargetBorrowAssets) {
      const flashRange = await buildFlashRange(mid)
      if (flashRange) {
        bestFlashAssets = mid
        low = mid
      } else {
        high = mid - 1n
      }
    } else {
      high = mid - 1n
    }
  }

  if (bestFlashAssets > 0n) {
    const sampleCount = 20n
    const flashSamples = new Set<string>()

    for (let index = 1n; index <= sampleCount; index += 1n) {
      flashSamples.add(((bestFlashAssets * index) / sampleCount).toString())
    }
    flashSamples.add(bestFlashAssets.toString())

    const sortedFlashSamples = [...flashSamples]
      .map((value) => BigInt(value))
      .filter((value) => value > 0n)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))

    for (const flashAssetsValue of sortedFlashSamples) {
      for (const point of await buildPointSeries(flashAssetsValue)) {
        appendPoint(point)
      }
    }
  }

  if (points.length === 0) {
    throw new Error('No leverage point satisfies the current Max LTV after / Min health after constraints.')
  }

  return [...points].sort((left, right) => {
    if (left.utilizationAfter < right.utilizationAfter) return -1
    if (left.utilizationAfter > right.utilizationAfter) return 1
    if (left.flashAssets < right.flashAssets) return -1
    if (left.flashAssets > right.flashAssets) return 1
    if (left.targetBorrowAssets < right.targetBorrowAssets) return -1
    if (left.targetBorrowAssets > right.targetBorrowAssets) return 1
    return 0
  })
}

export function findClosestDepositAutoLeveragePoint(parameters: {
  points: DepositAutoLeveragePoint[]
  flashAssets: bigint | null
  targetBorrowAssets: bigint | null
}) {
  if (parameters.points.length === 0) return 0

  let bestIndex = 0
  let bestScore: bigint | null = null

  for (let index = 0; index < parameters.points.length; index += 1) {
    const point = parameters.points[index]
    const flashDistance = parameters.flashAssets == null ? 0n : absBigInt(point.flashAssets - parameters.flashAssets)
    const targetDistance =
      parameters.targetBorrowAssets == null ? 0n : absBigInt(point.targetBorrowAssets - parameters.targetBorrowAssets)
    const score = targetDistance * 2n + flashDistance

    if (bestScore == null || score < bestScore) {
      bestIndex = index
      bestScore = score
    }
  }

  return bestIndex
}

export function findDepositAutoLeverageIndexForUtilization(parameters: {
  points: DepositAutoLeveragePoint[]
  targetUtilizationAfter: bigint
}) {
  if (parameters.points.length === 0) return 0

  let bestIndex = 0
  for (let index = 0; index < parameters.points.length; index += 1) {
    const point = parameters.points[index]
    if (point.utilizationAfter <= parameters.targetUtilizationAfter) {
      bestIndex = index
      continue
    }
    break
  }

  return bestIndex
}
