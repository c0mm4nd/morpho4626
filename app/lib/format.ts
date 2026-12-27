import { format } from '@morpho-org/morpho-ts'
import { formatUnits } from 'viem'

const dash = '—'
const limitFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 20 })
const compactFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

// Keep the displayed value on the same side of every applicable limit,
// including a user limit between two ordinary display ticks.
function riskDigits(value: bigint, scale: number, digits: number, up: boolean, limits: (bigint | undefined)[]) {
  for (const limit of limits) {
    if (limit == null) continue
    const distance = value > limit ? value - limit : limit - value
    if (distance > 0n && distance < 10n ** BigInt(scale - 5)) digits = Math.max(digits, 6)
    while (digits < scale) {
      const tick = 10n ** BigInt(scale - digits)
      const shown = (up ? value + tick - 1n : value) / tick * tick
      if (shown === value || (value < limit && shown < limit) || (value > limit && shown > limit)) break
      digits++
    }
  }
  return Math.min(digits, scale)
}

export const fmt = {
  usd: (value: number | null | undefined) => (value == null ? dash : format.short.digits(2).unit('$').of(value)),
  /** Axis-friendly compact number with consistent units across ticks (2.5K, 7.5K, 10K). */
  compact: (value: number) => compactFormat.format(value),
  /** Compact plain number, e.g. 1.23M */
  num: (value: number | null | undefined, digits = 2) => (value == null || !Number.isFinite(value) ? dash : format.short.digits(digits).of(value)),
  usdExact: (value: number | null | undefined) => (value == null ? dash : format.commas.digits(2).unit('$').of(value)),
  /** Compact token amount, e.g. 1.23M */
  amount: (value: bigint | null | undefined, decimals: number | undefined, digits = 2) =>
    value == null || decimals == null ? dash : format.short.digits(digits).of(value, decimals),
  /** Full-precision-ish token amount for inputs and previews. */
  exact: (value: bigint | null | undefined, decimals: number | undefined, digits = 6) =>
    value == null || decimals == null ? dash : format.commas.digits(digits).of(value, decimals),
  /** Lending limits retain every significant decimal. WADs must never round up to a safer threshold. */
  limit: (value: bigint | number | null | undefined) => {
    if (value == null) return dash
    if (typeof value === 'number') return Number.isFinite(value) ? limitFormat.format(value) : dash
    const percent = formatUnits(value, 16)
    return `${percent}${percent.includes('.') ? '' : '.0'}%`
  },
  /** Ratio given as a JS number (0.05 → 5.00%). */
  // Percentages round half-up (0.19999% → 0.20%) rather than truncate.
  pct: (value: number | null | undefined, digits = 2) => {
    if (value == null || !Number.isFinite(value)) return dash
    const pct = value * 100
    // Tiny non-zero rates keep two significant digits instead of collapsing to 0.00%.
    if (pct !== 0 && Math.abs(pct) < 10 ** -digits) return `${pct.toPrecision(2)}%`
    return `${decimalRound(pct, digits)}%`
  },
  /** Ratio given as a WAD bigint, rounded half-up exactly in integer arithmetic (no binary-float midpoints). */
  wadPct: (value: bigint | null | undefined, digits = 2) => (value == null ? dash : `${roundWad(value, 16, digits, 'half-up')}%`),
  /**
   * Loan-to-value: rounded **up**, so a position is never shown safer than it is. Pass `lltv` to get an
   * extra decimal within one percentage point of liquidation, where the last basis points matter.
   */
  ltv: (value: bigint | null | undefined, lltv?: bigint, digits?: number, maximum?: bigint) => {
    if (value == null) return dash
    // blue-sdk returns MaxUint256 when there is debt but the collateral is worth nothing.
    if (value >= MAX_UINT_256) return '∞ (no collateral value)'
    if (maximum != null && value >= maximum - 1n && value <= maximum + 1n) digits = 16
    const near = lltv != null && lltv - value < 10_000_000_000_000_000n
    return `${roundWad(value, 16, riskDigits(value, 16, digits ?? (near ? 3 : 2), true, [lltv, maximum]), 'up')}%`
  },
  /** Health factor: rounded **down**, with an extra decimal close to the 1.0 liquidation line. */
  hf: (value: bigint | null | undefined, digits?: number, minimum?: bigint) => {
    if (value == null) return dash
    if (value > INFINITE_HEALTH) return '∞'
    const cuts = [10n ** 18n, 105n * 10n ** 16n, 110n * 10n ** 16n, 150n * 10n ** 16n, minimum]
    return roundWad(value, 18, riskDigits(value, 18, digits ?? (value < 11n * 10n ** 17n ? 3 : 2), false, cuts), 'down')
  },
  wad: (value: bigint | null | undefined, digits = 2) =>
    value == null ? dash : format.number.digits(digits).of(Number(formatUnits(value, 18))),
}

export const toUsd = (value: bigint | null | undefined, decimals: number | undefined, price: number | undefined) =>
  value == null || decimals == null || price == null ? null : Number(formatUnits(value, decimals)) * price

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`

/** Morpho oracle prices are scaled by 1e36 and expressed in loan base units per collateral base unit. */
export const oraclePrice = (price: bigint | null | undefined, loanDecimals: number | undefined, collateralDecimals: number | undefined) =>
  price == null || loanDecimals == null || collateralDecimals == null ? null : Number(formatUnits(price, 36 + loanDecimals - collateralDecimals))

/** Rounds `value / 10^scale` to `digits` decimals in exact integer arithmetic. */
export function roundWad(value: bigint, scale: number, digits: number, mode: 'half-up' | 'up' | 'down') {
  const negative = value < 0n
  const abs = negative ? -value : value
  const unit = 10n ** BigInt(Math.max(0, scale - digits))
  let q = abs / unit
  const r = abs % unit
  if (mode === 'half-up' ? r * 2n >= unit : mode === 'up' ? r > 0n && !negative : r > 0n && negative) q += 1n
  const text = q.toString().padStart(digits + 1, '0')
  const out = digits > 0 ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text
  return negative && q > 0n ? `-${out}` : out
}

/** Health factors above this are effectively debt-free (e.g. dust debt) and render as ∞ everywhere. */
export const INFINITE_HEALTH = 10n ** 30n

const decimalFormats = new Map<number, Intl.NumberFormat>()
/**
 * Rounds half-up on the decimal representation (1.005 → 1.01), not on the binary double (which would give
 * 1.00). `toPrecision(15)` recovers the intended decimal; Intl then rounds that string exactly.
 */
export function decimalRound(value: number, digits: number) {
  let formatter = decimalFormats.get(digits)
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false, roundingMode: 'halfExpand' } as Intl.NumberFormatOptions)
    decimalFormats.set(digits, formatter)
  }
  return formatter.format(value.toPrecision(15) as unknown as number)
}

const MAX_UINT_256 = 2n ** 256n - 1n
