import { describe, expect, it } from 'vitest'
import { fluidHealth } from './fluid'

describe('Fluid liquidation price (raw units, 1e27)', () => {
  it('handles 18-decimal collateral against 6-decimal debt without rescaling twice', () => {
    expect(fluidHealth(10n ** 18n, 1000n * 10n ** 6n, 1500n * 10n ** 15n, 9000)).toBe(135n * 10n ** 16n)
  })
  it('keeps a genuine zero but does not infer one from missing prices or no debt', () => {
    expect(fluidHealth(0n, 1n, 1n, 9000)).toBe(0n)
    expect(fluidHealth(1n, 1n, 0n, 9000)).toBeUndefined()
    expect(fluidHealth(1n, 0n, 1n, 9000)).toBeUndefined()
  })
  it('floors a fractional WAD', () => {
    expect(fluidHealth(1n, 3n, 10n ** 27n, 10000)).toBe(10n ** 18n / 3n)
  })
})
