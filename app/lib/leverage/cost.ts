import { roundingRisk } from '../vault/shareProtection'

export function roundingWarning(cost: bigint, value: bigint) {
  const risk = roundingRisk(cost, value)
  if (risk === 'block') throw new Error('Amount too small. Rounding loss reaches 1%. Increase the amount.')
  return risk === 'warn' ? 'Rounding loss may reach 0.1% or more. Consider a larger amount.' : undefined
}

// Compare before division. Round signed costs towards +infinity, including premiums.
export function oracleCost(input: bigint, net: bigint) {
  if (input <= 0n || net <= 0n || net * 10000n < input * 9900n) {
    throw new Error('Net proceeds unavailable or more than 1% below oracle value.')
  }
  const loss = (input - net) * 10000n
  return loss > 0n ? (loss + input - 1n) / input : loss / input
}
