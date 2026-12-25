import { formatUnits, isAddress, parseUnits, type Address, type Hex } from 'viem'
import { type MarketParams, type MorphoBundlerDepositAssetRoute } from '../../../sdk/morphoBundlerOfficial.js'

export function parseMarketParams(parameters: {
  loanToken: string
  collateralToken: string
  oracle: string
  irm: string
  lltv: string
}): MarketParams {
  return {
    loanToken: assertAddress(parameters.loanToken),
    collateralToken: assertAddress(parameters.collateralToken),
    oracle: assertAddress(parameters.oracle),
    irm: assertAddress(parameters.irm),
    lltv: BigInt(parameters.lltv),
  }
}

export function parseOptionalMarketId(value: string): Hex | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
    throw new Error(`Invalid market id: ${value}`)
  }
  return trimmed as Hex
}

export function parseOptionalTokenAmount(parameters: {
  value: string
  label: string
  decimals: number
}) {
  const trimmed = parameters.value.trim()
  if (!trimmed) return undefined

  const parsed = parseUnits(trimmed, parameters.decimals)
  if (parsed < 0n) {
    throw new Error(`${parameters.label} must be greater than or equal to zero.`)
  }
  return parsed
}

export function describeDepositAssetRoute(parameters: {
  route: MorphoBundlerDepositAssetRoute
  loanTokenSymbol: string
  vaultAssetSymbol: string
  vaultSymbol: string
}) {
  if (parameters.route.kind === 'direct') {
    return `${parameters.loanTokenSymbol} -> ${parameters.vaultSymbol}`
  }

  return `${parameters.loanTokenSymbol} -> LitePSM -> ${parameters.vaultAssetSymbol} -> ${parameters.vaultSymbol}`
}

export function formatPercent(value: number | null | undefined, digits = 2) {
  if (value == null || !Number.isFinite(value)) return 'N/A'
  return `${(value * 100).toFixed(digits)}%`
}

export function formatWadPercent(value: bigint | null | undefined, digits = 2) {
  if (value == null) return 'N/A'
  return `${(Number(formatUnits(value, 18)) * 100).toFixed(digits)}%`
}

export function formatWadPercentValue(value: bigint | null | undefined, digits = 2) {
  if (value == null) return ''
  return (Number(formatUnits(value, 18)) * 100).toFixed(digits)
}

export function formatFactor(value: bigint | null | undefined, digits = 3) {
  if (value == null) return 'N/A'
  const normalized = Number(formatUnits(value, 18))
  if (!Number.isFinite(normalized)) return 'N/A'
  return `${normalized.toFixed(digits)}x`
}

export function parseUnsignedInt(value: string, label: string) {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label} is required.`)
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${label} must be a non-negative integer.`)
  return parsed
}

export function parseBps(value: string) {
  return BigInt(parseUnsignedInt(value, 'Bps'))
}

export function parseOptionalPercentWad(value: string, label: string) {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const parsed = parseUnits(trimmed, 16)
  if (parsed <= 0n) throw new Error(`${label} must be greater than zero.`)
  if (parsed > 1_000_000_000_000_000_000n) throw new Error(`${label} cannot exceed 100%.`)
  return parsed
}

export function parseOptionalFactorWad(value: string, label: string) {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const parsed = parseUnits(trimmed, 18)
  if (parsed <= 0n) throw new Error(`${label} must be greater than zero.`)
  return parsed
}

export function assertAddress(value: string): Address {
  if (!isAddress(value)) throw new Error(`Invalid address: ${value}`)
  return value
}

export function stringifyForDisplay(value: unknown): string {
  return JSON.stringify(
    value,
    (_, currentValue) => (typeof currentValue === 'bigint' ? currentValue.toString() : currentValue),
    2,
  )
}

export function absBigInt(value: bigint) {
  return value < 0n ? -value : value
}

export function minBigInt(left: bigint, right: bigint) {
  return left < right ? left : right
}

export function clampNumber(value: number, min: number, max: number) {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}
