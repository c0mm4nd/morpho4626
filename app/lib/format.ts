import { format } from '@morpho-org/morpho-ts'
import { formatUnits } from 'viem'

const dash = '—'

export const fmt = {
  usd: (value: number | null | undefined) => (value == null ? dash : format.short.digits(2).unit('$').of(value)),
  /** Compact plain number, e.g. 1.23M */
  num: (value: number | null | undefined, digits = 2) => (value == null || !Number.isFinite(value) ? dash : format.short.digits(digits).of(value)),
  usdExact: (value: number | null | undefined) => (value == null ? dash : format.commas.digits(2).unit('$').of(value)),
  /** Compact token amount, e.g. 1.23M */
  amount: (value: bigint | null | undefined, decimals: number | undefined, digits = 2) =>
    value == null || decimals == null ? dash : format.short.digits(digits).of(value, decimals),
  /** Full-precision-ish token amount for inputs and previews. */
  exact: (value: bigint | null | undefined, decimals: number | undefined, digits = 6) =>
    value == null || decimals == null ? dash : format.commas.digits(digits).of(value, decimals),
  /** Ratio given as a JS number (0.05 → 5.00%). */
  // Percentages round half-up (0.19999% → 0.20%) rather than truncate.
  pct: (value: number | null | undefined, digits = 2) =>
    value == null || !Number.isFinite(value) ? dash : `${(value * 100).toFixed(digits)}%`,
  /** Ratio given as a WAD bigint. */
  wadPct: (value: bigint | null | undefined, digits = 2) =>
    value == null ? dash : `${Number(formatUnits(value, 16)).toFixed(digits)}%`,
  wad: (value: bigint | null | undefined, digits = 2) =>
    value == null ? dash : format.number.digits(digits).of(Number(formatUnits(value, 18))),
}

export const toUsd = (value: bigint | null | undefined, decimals: number | undefined, price: number | undefined) =>
  value == null || decimals == null || price == null ? null : Number(formatUnits(value, decimals)) * price

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`

/** Morpho oracle prices are scaled by 1e36 and expressed in loan base units per collateral base unit. */
export const oraclePrice = (price: bigint | null | undefined, loanDecimals: number | undefined, collateralDecimals: number | undefined) =>
  price == null || loanDecimals == null || collateralDecimals == null ? null : Number(formatUnits(price, 36 + loanDecimals - collateralDecimals))
