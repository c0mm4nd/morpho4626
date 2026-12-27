import { AccrualPosition, Market, getChainAddresses } from '@morpho-org/blue-sdk'
import { createPublicClient, http, maxUint256 } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildMorphoBundlerRedeemPlan } from '../../../sdk/morphoBundlerOfficial.js'
import { SUSDF_USDF_ETHEREUM_MARKET_PARAMS as params } from '../../../sdk/markets.js'
import {
  computeDepositAutoLeveragePoints,
  findClosestDepositAutoLeveragePoint,
  findDepositAutoLeverageIndexForUtilization,
} from './autoLeverage'
import { prepareBundle } from './prepareBundle'
import { buildBundleDraft } from './draft'
import { buildDepositPlanWithPreview, simulateDepositExecutionPreview, simulateRedeemExecutionPreview } from './preview'
import { findMaxWithdrawForConstraints, previewDepositConstraints, satisfiesDepositRiskConstraints } from './risk'
import { resolveDepositSizing, resolveRedeemSizing } from './sizing'
import * as snapshots from './snapshots'
import { findAdjustedDepositFlashPlan, resolveDepositStrategy, scaleWrappedFlashQuote } from './strategy'
import type { BaseSnapshot, VaultSnapshot } from './types'
import { parseOptionalPercentWad, parseOptionalFactorWad, parseOptionalTokenAmount, formatWadPercent } from './utils'

const account = '0x1111111111111111111111111111111111111111'
const vault = params.collateralToken
const route = { kind: 'direct', loanToken: params.loanToken, vaultAsset: params.loanToken } as const

// Use a 1:1 oracle and a million shares per asset, including the virtual shares.
function snapshot(): BaseSnapshot {
  const market = new Market({
    params,
    totalSupplyAssets: 10_000n, totalSupplyShares: 10_000_000_000n,
    totalBorrowAssets: 2_000n, totalBorrowShares: 2_000_000_000n,
    price: 10n ** 36n, fee: 0n, lastUpdate: 1n,
  })
  const accrualPosition = new AccrualPosition({
    user: account, collateral: 1000n, borrowShares: 400_000_000n, supplyShares: 0n,
  }, market)
  const { bundler3 } = getChainAddresses(1)
  return {
    market, accrualPosition, marketParams: params, marketId: market.id,
    borrowShares: accrualPosition.borrowShares, borrowAssets: accrualPosition.borrowAssets,
    collateral: accrualPosition.collateral, estimatedFullRepayAssets: accrualPosition.borrowAssets,
    morphoNonce: 0n, isBundlerAuthorized: false,
    bundler3: bundler3.bundler3, generalAdapter1: bundler3.generalAdapter1,
    loanTokenSymbol: 'USD', collateralTokenSymbol: 'vUSD', loanTokenDecimals: 0, collateralTokenDecimals: 0,
    maxFlashLoanAssets: 1000n, maxWrappedFlashLoanShares: 1000n,
    marketBorrowLiquidityAssets: market.liquidity,
    walletLoanTokenBalance: 200n, walletLoanTokenAllowanceToAdapter: 100n,
  }
}

function vaultSnapshot(): VaultSnapshot {
  return {
    asset: params.loanToken, assetSymbol: 'USD', assetDecimals: 0, depositAssetRoute: route,
    depositValue: 200n, redeemCost: 1000n, redeemShares: 1000n, previewRedeemAssets: 1000n, depositAssets: 200n, previewDepositShares: 200n,
    wrappedFlashLoanTargetAssets: 0n, wrappedFlashLoanRequestedShares: 0n, wrappedFlashLoanShares: 0n,
    wrappedFlashLoanRedeemAssets: 0n, wrappedFlashLoanRepaymentAssets: 0n,
  }
}

const inputs = {
  flashAssetKind: 'loan-token', walletAssets: '', flashAssets: '', totalDepositAssets: '200',
  finalBorrowAssets: '', loanTokenDecimals: 0, vaultAssetSymbol: 'USD', depositAssetRoute: route,
} as const
const context = {
  chainId: 1, account, vault, depositAssetRoute: route, flashAssetKind: 'loan-token',
  previewDepositShares: 200n, depositSlippageBps: 0n, authorizationDeadline: 1n, autoRevoke: true,
} as const

describe('deposit sizing and execution', () => {
  it('caps implicit wallet funding at the allowance and derives flash and final debt', () => {
    expect(resolveDepositSizing({ ...inputs, snapshot: snapshot() })).toMatchObject({
      walletAssets: 100n, flashAssets: 100n, targetBorrowAssets: 500n,
      autoDerivedWalletAssets: true, autoDerivedFlashAssets: true,
    })
  })

  it('rejects insufficient repayment, insufficient allowance and negative amounts', () => {
    const args = { ...inputs, snapshot: snapshot() }
    expect(() => resolveDepositSizing({ ...args, finalBorrowAssets: '499' })).toThrow(/at least 500/)
    expect(() => resolveDepositSizing({ ...args, walletAssets: '101' })).toThrow(/allowance/)
    expect(() => parseOptionalTokenAmount({ value: '-1', label: 'Amount', decimals: 6 })).toThrow()
  })

  it('reserves the wrapped share mint cost and rejects a stale quote', () => {
    const args = {
      ...inputs, snapshot: snapshot(), flashAssetKind: 'vault-shares', flashAssets: '80', totalDepositAssets: '',
      walletAssets: '10', vaultSnapshot: {
        wrappedFlashLoanRequestedShares: 80n, wrappedFlashLoanShares: 80n,
        wrappedFlashLoanRedeemAssets: 101n, wrappedFlashLoanRepaymentAssets: 103n,
      },
    } as const
    expect(resolveDepositSizing(args)).toMatchObject({ totalDepositAssets: 111n, targetBorrowAssets: 503n })
    expect(() => resolveDepositSizing({ ...args, flashAssets: '81' })).toThrow(/updating/)
    expect(scaleWrappedFlashQuote({ baseShares: 80n, baseCollateralAssets: 101n, baseRepaymentAssets: 103n, shares: 40n }))
      .toEqual({ flashLoanCollateralAssets: 50n, flashLoanRepaymentAssets: 52n })
  })

  it('builds the authorization, collateral, borrow and revoke actions and previews without mutating the position', () => {
    const base = snapshot()
    const plan = buildDepositPlanWithPreview({
      ...context, snapshot: base, walletAssetsValue: 100n, flashAssetsValue: 100n,
      targetDepositAssetsValue: 200n, targetBorrowAssetsValue: 500n,
    })
    expect(plan.actions.map((action) => action.type)).toEqual([
      'morphoSetAuthorizationWithSig', 'erc20TransferFrom', 'morphoFlashLoan',
      'erc20Transfer', 'erc20Transfer', 'morphoSetAuthorizationWithSig',
    ])
    const flash = plan.actions[2]
    expect(flash.type === 'morphoFlashLoan' && flash.args[2].map((action) => action.type))
      .toEqual(['erc4626Deposit', 'morphoSupplyCollateral', 'morphoBorrow'])
    const preview = simulateDepositExecutionPreview({ summary: plan.summary, previewDepositShares: 200n })
    expect(preview).toMatchObject({ completed: true, iterationCount: 1, finalBorrowAssets: 500n })
    expect(preview.finalPosition.collateral).toBe(1200n)
    expect(base.accrualPosition.collateral).toBe(1000n)
    expect(base.accrualPosition.borrowAssets).toBe(400n)
  })

  it('reduces the flash loan to leave enough callback liquidity and completes the loop', () => {
    const base = { ...snapshot(), maxFlashLoanAssets: 150n }
    const requestedSizing = resolveDepositSizing({ ...inputs, snapshot: base })
    const args = { ...context, snapshot: base, requestedSizing }
    expect(findAdjustedDepositFlashPlan(args)?.flashAssets).toBe(50n)
    const strategy = resolveDepositStrategy(args)
    expect(strategy.autoAdjustedFlashAssets).toBe(true)
    expect(strategy.requestedSizing.flashAssets).toBe(100n)
    expect(strategy.solvedPlan.summary).toMatchObject({
      completed: true, loopEnabled: true, totalDepositAssets: 200n, finalBorrowAssets: 500n,
    })
    expect(previewDepositConstraints(strategy, base, route).maxFlashAssetsAtCurrentTarget).toBe(50n)
  })
})

describe('redeem sizing and execution', () => {
  const redeem = {
    builderMode: 'redeem', redeemFlashAssetKind: 'loan-token', repayAssets: '',
    withdrawCollateralAssets: '', flashBufferBps: '30', loanTokenDecimals: '0',
  } as const

  it('rounds the flash buffer up, caps liquidity and handles partial repayment', () => {
    const result = resolveRedeemSizing({
      ...redeem, baseSnapshot: { ...snapshot(), maxFlashLoanAssets: 201n }, vaultSnapshot: null,
      repayAssets: '200', withdrawCollateralAssets: '500',
    })
    expect(result).toMatchObject({
      error: '', resolvedRepayMode: 'exact-assets', resolvedFlashAssets: 201n,
      resolvedWithdrawAll: false, ltvAfter: 4n * 10n ** 17n,
    })
  })

  it.each([402n, 200n])('caps the price and burns all live shares on the final repay with %s flash assets', flashAssets => {
    const plan = buildMorphoBundlerRedeemPlan({
      chainId: 1, account, marketParams: params, vault, flashAssets, repayMode: 'full-shares',
      withdrawCollateralAssets: 900n, previewRedeemAssets: 900n, minVaultSharePriceE27: 1n,
      authorizationNonce: 0n, authorizationDeadline: 1n, accrualPosition: snapshot().accrualPosition,
      repaySlippageBps: 0n,
    })
    expect(plan.loop.completed).toBe(true)
    expect(plan.loop.finalPosition.borrowShares).toBe(0n)
    const flash = plan.actions.find(a => a.type === 'morphoFlashLoan')!
    const repayments = flash.args[2].filter(a => a.type === 'morphoRepay')
    expect(repayments).toHaveLength(flashAssets === 402n ? 1 : 2)
    if (flashAssets === 200n) expect(repayments[0]!.args.slice(1, 3)).toEqual([200n, 0n])
    expect(repayments.at(-1)!.args).toEqual([params, 0n, maxUint256, 10n ** 21n, account, [], false])
  })

  it('reports an unsafe withdrawal after a partial repay', () => {
    const preview = simulateRedeemExecutionPreview({
      snapshot: snapshot(), repayMode: 'exact-assets', repayAssets: 100n, requestedWithdrawCollateral: 1000n,
    })
    expect(preview.afterRepayPosition.borrowAssets).toBe(300n)
    expect(preview.afterWithdrawPosition).toBeNull()
    expect(preview.withdrawError).toBeTruthy()
  })

  it('builds a full exit draft with a deterministic deadline and net assets', () => {
    const base = snapshot()
    const preview = vaultSnapshot()
    const redeemSizing = resolveRedeemSizing({ ...redeem, baseSnapshot: base, vaultSnapshot: preview })
    expect(redeemSizing.resolvedFlashAssets).toBe(402n)
    const draft = buildBundleDraft({
      ...params, ...redeem, lltv: String(params.lltv), account, chainId: 1, collateralTokenDecimals: '0',
      baseSnapshot: base, vaultSnapshot: preview, vaultAddress: vault, autoRevoke: true, redeemSizing,
      hasMorphoChain: false, isCurrentChainSupported: true, morphoChainsError: '', snapshotError: '', vaultError: '',
      activeDepositSizing: null, activeDepositStrategy: null, resolvedDepositSizing: { error: '' },
      resolvedDepositStrategy: { error: '' }, depositSlippageBps: '0', redeemSlippageBps: '0',
      withdrawAllCollateral: true, now: 100000, authorizationDeadlineMinutes: '30',
    })
    expect(draft.error).toBe('')
    expect(draft).toMatchObject({ authorizationDeadline: 1900n, expectedRepayAssets: 400n, estimatedNetAssets: 600n })
    expect(draft.executionPreview).toMatchObject({ kind: 'redeem', repayShares: base.borrowShares, withdrawError: null })
  })
})

describe('risk and leverage search', () => {
  afterEach(() => vi.restoreAllMocks())

  it('checks inclusive LTV and health boundaries and finds the largest permissible withdrawal', () => {
    const position = snapshot().accrualPosition
    const maxLtvAfter = parseOptionalPercentWad('50', 'LTV')
    expect(formatWadPercent(position.ltv)).toBe('40.00%')
    expect(() => parseOptionalPercentWad('101', 'LTV')).toThrow(/100%/)
    expect(satisfiesDepositRiskConstraints(position, { maxLtvAfter: 4n * 10n ** 17n, minHealthAfter: 22875n * 10n ** 14n })).toBe(true)
    expect(satisfiesDepositRiskConstraints(position, { minHealthAfter: parseOptionalFactorWad('3', 'HF') })).toBe(false)
    expect(findMaxWithdrawForConstraints({
      afterRepayPosition: position, maxWithdraw: 500n, riskConstraints: { maxLtvAfter },
    })).toBe(200n)
  })

  it('samples real plans against a fixed vault quote and orders feasible points by utilization', async () => {
    vi.spyOn(snapshots, 'fetchVaultSnapshot').mockImplementation(async ({ assets }) => ({
      ...vaultSnapshot(), depositAssets: assets, previewDepositShares: assets,
    }))
    const points = await computeDepositAutoLeveragePoints({
      chainId: 1, account, baseSnapshot: { ...snapshot(), maxFlashLoanAssets: 40n },
      vaultAddress: vault, activeDepositAssetRoute: route, depositSlippageBps: '0', autoRevoke: true,
      maxLtvAfter: '39', minHealthAfter: '', customLitePsmRoutes: [],
      client: createPublicClient({ transport: http('http://localhost') }),
    }, { walletAssetsValue: 100n })
    expect(points.length).toBeGreaterThan(1)
    expect(points.some((p) => p.flashAssets > 0n)).toBe(true)
    for (const [index, point] of points.entries()) {
      expect(point.targetBorrowAssets * 100n).toBeLessThanOrEqual(39n * (1000n + point.totalDepositAssets))
      if (index) expect(point.utilizationAfter).toBeGreaterThanOrEqual(points[index - 1].utilizationAfter)
    }
    const last = points.at(-1)!
    expect(findDepositAutoLeverageIndexForUtilization({ points, targetUtilizationAfter: last.utilizationAfter })).toBe(points.length - 1)
    expect(findClosestDepositAutoLeveragePoint({ points, flashAssets: last.flashAssets, targetBorrowAssets: last.targetBorrowAssets })).toBe(points.length - 1)
  })
})

describe('pre-signature refresh', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each(['deposit', 'redeem'] as const)('refreshes the nonce and quotes before a %s', async (builderMode) => {
    const base = { ...snapshot(), morphoNonce: 8n }
    vi.spyOn(snapshots, 'fetchBaseSnapshot').mockResolvedValue(base)
    const quote = vi.spyOn(snapshots, 'fetchVaultSnapshot').mockResolvedValue(vaultSnapshot())
    const { plan } = await prepareBundle({
      confirmedPosition: snapshot(),
      ...params, lltv: String(params.lltv), marketIdInput: base.marketId,
      publicClient: createPublicClient({ transport: http('http://localhost') }),
      account, chainId: 1, builderMode, repayAssets: '', flashBufferBps: '30',
      authorizationDeadlineMinutes: '30', withdrawAllCollateral: true, withdrawCollateralAssets: '',
      depositFlashAssetKind: 'loan-token', depositFlashLoanAssets: '100', vaultAddress: vault,
      redeemFlashAssetKind: 'loan-token', customLitePsmRoutes: [], depositWalletAssets: '100',
      depositFinalAmount: '200', depositFinalBorrowAmount: '', depositSlippageBps: '0',
      redeemSlippageBps: '0', autoRevoke: true,
    })
    expect(plan.authorization.authorize?.nonce).toBe(8n)
    expect(plan.authorization.revoke?.nonce).toBe(9n)
    if (builderMode === 'deposit') {
      expect(quote.mock.calls.map(([request]) => request.assets)).toEqual([0n, 200n])
      expect('summary' in plan && plan.summary.finalBorrowAssets).toBe(500n)
    } else {
      expect(quote.mock.calls.map(([request]) => request.shares)).toEqual([1000n])
      expect('loop' in plan && plan.loop.netLoanTokenOut).toBe(600n)
    }
  })
})
