import { describe, expect, it } from 'vitest'
import { summarizeDashboard, type SummaryInput, type SummaryMarketRow } from './summary'

const WAD = 10n ** 18n
const row = (over: Omit<Partial<SummaryMarketRow>, 'position'> & { position?: Partial<SummaryMarketRow['position']> } = {}): SummaryMarketRow => ({
  supplyUsd: null, borrowUsd: null, collateralUsd: null, apyKnown: true, riskKnown: true, fullyPriced: true, accrued: true,
  ...over,
  position: { supplyShares: 0n, borrowShares: 0n, collateral: 0n, supplyAssets: 0n, borrowAssets: 0n, market: { supplyApy: 0 }, ...over.position },
})
const borrow = (hf: bigint, over: Partial<SummaryMarketRow> = {}) =>
  row({ collateralUsd: 49_390, borrowUsd: 42_400, ...over, position: { collateral: 1n, borrowShares: 1n, borrowAssets: 1n, healthFactor: hf } })
const supply = (over: Partial<SummaryMarketRow> = {}) =>
  row({ supplyUsd: 1000, ...over, position: { supplyShares: 1n, supplyAssets: 1n, market: { supplyApy: 0.05 } } })
const run = (input: Partial<SummaryInput>) => summarizeDashboard({ markets: [], vaults: [], missingMarkets: [], missingVaults: 0, discoveryFailed: [], debtsUnknown: false, ...input })

describe('dashboard summary completeness', () => {
  it('complete data: nothing partial', () => {
    const { summary, gaps } = run({ markets: [borrow(WAD * 999n / 1000n), supply()] })
    expect(summary.netUsd).toBeCloseTo(49_390 + 1000 - 42_400)
    expect([summary.partial, summary.collateralPartial, summary.debtPartial, summary.earningPartial]).toEqual([false, false, false, false])
    expect(summary.lowestHf).toBe(WAD * 999n / 1000n)
    expect(gaps.healthUnknown).toBe(0)
  })
  it('collateral without a price drops the whole borrow and marks debt and collateral partial (round 24)', () => {
    const { summary } = run({ markets: [borrow(WAD, { fullyPriced: false, collateralUsd: null })] })
    expect(summary.borrowUsd).toBe(0)
    expect(summary.debtPartial).toBe(true)
    expect(summary.collateralPartial).toBe(true)
    expect(summary.partial).toBe(true)
  })
  it('un-accrued supply-only position does not touch debt or collateral (round 23/24)', () => {
    const { summary, gaps } = run({ markets: [borrow(2n * WAD), supply({ accrued: false, apyKnown: false })] })
    expect(gaps.unaccruedDebt).toBe(0)
    expect(summary.debtPartial).toBe(false)
    expect(summary.collateralPartial).toBe(false)
    expect(summary.earningPartial).toBe(true)
    expect(summary.borrowUsd).toBe(42_400)
  })
  it('un-accrued debt is flagged and excluded', () => {
    const { summary, gaps } = run({ markets: [borrow(WAD, { accrued: false, riskKnown: false, apyKnown: false })] })
    expect(gaps.unaccruedDebt).toBe(1)
    expect(gaps.healthUnknown).toBe(1)
    expect(summary.debtPartial).toBe(true)
    expect(summary.lowestHf).toBeUndefined()
  })
  it('an unreadable borrowing position makes health unknown even if others are green (round 21)', () => {
    const { summary, gaps } = run({ markets: [borrow(173n * WAD / 100n)], missingMarkets: [{ borrow_shares: 1n, collateral_assets: 1n, supply_shares: 0n }] })
    expect(gaps.healthUnknown).toBe(1)
    expect(summary.debtPartial).toBe(true)
    expect(summary.lowestHf).toBe(173n * WAD / 100n)
  })
  it('an unreadable supply-only position does not mark debt partial', () => {
    const { summary } = run({ missingMarkets: [{ borrow_shares: 0n, collateral_assets: 0n, supply_shares: 1n }] })
    expect(summary.debtPartial).toBe(false)
    expect(summary.earningPartial).toBe(true)
    expect(summary.partial).toBe(true)
  })
  it('failed market discovery makes debts unknown', () => {
    const { summary } = run({ debtsUnknown: true, discoveryFailed: ['market positions'] })
    expect([summary.partial, summary.debtPartial, summary.collateralPartial]).toEqual([true, true, true])
  })
  it('average APY uses known rates only', () => {
    const { summary } = run({ vaults: [{ assets: 1n, usd: 100, apy: 0.1, apyFailed: false }, { assets: 1n, usd: 100, apy: null, apyFailed: true }] })
    expect(summary.avgEarnApy).toBeCloseTo(0.1)
    expect(summary.avgApyPartial).toBe(true)
  })
  it('an inconsistent fullyPriced flag cannot hide a missing debt value', () => {
    const { summary } = run({ markets: [borrow(WAD, { borrowUsd: null })] })
    expect(summary.debtPartial).toBe(true)
  })
  it('a "trusted" borrow without a health factor still makes health unknown', () => {
    const r = borrow(2n * WAD)
    const { gaps, summary } = run({ markets: [{ ...r, position: { ...r.position, healthFactor: undefined } }, borrow(3n * WAD)] })
    expect(gaps.healthUnknown).toBe(1)
    expect(summary.lowestHf).toBe(3n * WAD)
  })
  it('one of two borrows unpriced on the debt side', () => {
    const { summary } = run({ markets: [borrow(WAD, { fullyPriced: false, borrowUsd: null }), borrow(2n * WAD, { borrowUsd: 24_400 })] })
    expect(summary.borrowUsd).toBe(24_400)
    expect(summary.debtPartial).toBe(true)
  })
  it('weights the average APY by value', () => {
    const { summary } = run({ vaults: [{ assets: 1n, usd: 300, apy: 0.1, apyFailed: false }, { assets: 1n, usd: 100, apy: 0.02, apyFailed: false }] })
    expect(summary.avgEarnApy).toBeCloseTo(0.08)
    expect(summary.avgApyPartial).toBe(false)
  })
  it('failed vault discovery marks net worth and earning partial, not debt', () => {
    const { summary } = run({ discoveryFailed: ['Vault V2 positions'] })
    expect([summary.partial, summary.earningPartial, summary.debtPartial]).toEqual([true, true, false])
  })
})
