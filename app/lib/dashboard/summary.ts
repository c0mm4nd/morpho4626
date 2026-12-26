import { formatUnits } from 'viem'

/** The slice of a market position row the summary needs (structural, so tests can build plain objects). */
export type SummaryMarketRow = {
  position: {
    supplyShares: bigint
    borrowShares: bigint
    collateral: bigint
    supplyAssets: bigint
    borrowAssets: bigint
    healthFactor?: bigint
  }
  /** Instantaneous supply APY (read at a safe timestamp by the caller). */
  supplyApy: number
  supplyUsd: number | null
  borrowUsd: number | null
  collateralUsd: number | null
  apyKnown: boolean
  riskKnown: boolean
  fullyPriced: boolean
  accrued: boolean
}
export type SummaryVaultRow = { assets: bigint; usd: number | null; apy: number | null; apyFailed: boolean }
/** A market position the API reported but that could not be loaded. */
export type MissingMarket = { borrow_shares: bigint; collateral_assets: bigint; supply_shares: bigint }

export type SummaryInput = {
  markets: SummaryMarketRow[]
  vaults: SummaryVaultRow[]
  missingMarkets: MissingMarket[]
  missingVaults: number
  /** Position lists that could not be fetched at all (e.g. "market positions", "Vault V2 positions"). */
  discoveryFailed: string[]
  /** The market position list itself failed: debts may exist that are not visible at all. */
  debtsUnknown: boolean
}

const sum = (values: (number | null)[]) => values.reduce<number>((acc, v) => acc + (v ?? 0), 0)

/**
 * Dashboard totals and their completeness. Rules:
 * - USD totals take only positions whose every non-zero side is priced and accrued (half a position would
 *   swing net worth by the missing side).
 * - A card is partial exactly when a position carrying that side is left out, unreadable, or undiscoverable.
 * - Lowest health is over trustworthy positions; any untrusted or unreadable debt makes it unknown.
 */
export function summarizeDashboard({ markets, vaults, missingMarkets, missingVaults, discoveryFailed, debtsUnknown }: SummaryInput) {
  // Re-derive from the values too, so an inconsistent flag can never put a half-valued position in a total.
  const counted = (m: SummaryMarketRow) => m.fullyPriced && m.accrued
    && (m.position.supplyAssets === 0n || m.supplyUsd != null)
    && (m.position.collateral === 0n || m.collateralUsd != null)
    && (m.position.borrowAssets === 0n || m.borrowUsd != null)
  const trusted = (m: SummaryMarketRow) => m.riskKnown && m.position.healthFactor != null
  const priced = markets.filter(counted)
  const excluded = markets.filter((m) => !counted(m))
  const borrowing = markets.filter((m) => m.position.borrowShares > 0n)

  const lowestHf = borrowing.filter(trusted).reduce<bigint | undefined>((min, m) => {
    const hf = m.position.healthFactor
    return hf != null && (min == null || hf < min) ? hf : min
  }, undefined)

  const vaultUsd = sum(vaults.map((v) => v.usd))
  const supplyUsd = sum(priced.map((m) => m.supplyUsd))
  const collateralUsd = sum(priced.map((m) => m.collateralUsd))
  const borrowUsd = sum(priced.map((m) => m.borrowUsd))
  const earning = vaults.map((v) => ({ usd: v.usd, apy: v.apy }))
    .concat(priced.filter((m) => m.position.supplyShares > 0n).map((m) => ({ usd: m.supplyUsd, apy: m.apyKnown ? m.supplyApy : null })))
  const rated = earning.filter((e): e is { usd: number; apy: number } => e.usd != null && e.apy != null)
  const ratedUsd = rated.reduce((acc, e) => acc + e.usd, 0)

  const unaccrued = markets.filter((m) => !m.accrued)
  const gaps = {
    discoveryFailed,
    /** Positions with an unknown rate: amounts not accrued to now, left out of USD totals. */
    unaccrued: unaccrued.length,
    /** Of those, positions with debt: the shown debt is understated. */
    unaccruedDebt: unaccrued.filter((m) => m.position.borrowShares > 0n).length,
    missingMarkets: missingMarkets.length,
    missingVaults,
    /** Positions left out of USD totals for lack of a price on some side (accrued ones; un-accrued are counted above). */
    unpriced: vaults.filter((v) => v.assets > 0n && v.usd == null).length + markets.filter((m) => m.accrued && !counted(m)).length,
    apyUnknown: vaults.filter((v) => v.apyFailed).length + markets.filter((m) => !m.apyKnown).length,
    /** Borrowing positions whose health cannot be trusted, loaded or not. */
    healthUnknown: borrowing.filter((m) => !trusted(m)).length + missingMarkets.filter((p) => p.borrow_shares > 0n).length,
    debtsUnknown,
  }

  const vaultsIncomplete = missingVaults > 0 || discoveryFailed.some((d) => d.startsWith('Vault'))
  return {
    gaps,
    summary: {
      netUsd: vaultUsd + supplyUsd + collateralUsd - borrowUsd,
      partial: excluded.length > 0 || vaults.some((v) => v.assets > 0n && v.usd == null) || missingMarkets.length > 0 || vaultsIncomplete || debtsUnknown,
      earningUsd: sum(earning.map((e) => e.usd)),
      earningPartial: excluded.some((m) => m.position.supplyShares > 0n) || vaults.some((v) => v.assets > 0n && v.usd == null)
        || missingMarkets.some((p) => p.supply_shares > 0n) || vaultsIncomplete || debtsUnknown,
      avgEarnApy: ratedUsd > 0 ? rated.reduce((acc, e) => acc + e.usd * e.apy, 0) / ratedUsd : null,
      /** Some supplied value is missing from the average (unknown rate, unpriced, or left out of totals). */
      avgApyPartial: rated.length < earning.length || excluded.some((m) => m.position.supplyShares > 0n),
      collateralUsd,
      collateralPartial: excluded.some((m) => m.position.collateral > 0n) || missingMarkets.some((p) => p.collateral_assets > 0n) || debtsUnknown,
      borrowUsd,
      debtPartial: excluded.some((m) => m.position.borrowShares > 0n) || missingMarkets.some((p) => p.borrow_shares > 0n) || debtsUnknown,
      lowestHf,
      lowestHfValue: lowestHf != null ? Number(formatUnits(lowestHf, 18)) : null,
    },
  }
}
