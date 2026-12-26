import { describe, expect, it } from 'vitest'
import { fmt, roundWad } from './format'

const wad = (n: string) => BigInt(n)

describe('risk-aware formatting', () => {
  it('rounds WAD percentages half-up without float midpoints', () => {
    expect(fmt.wadPct(wad('10050000000000000'))).toBe('1.01%') // 1.005%
    expect(fmt.wadPct(wad('26750000000000000'))).toBe('2.68%') // 2.675%
    expect(fmt.wadPct(wad('1999999969488000'))).toBe('0.20%')
  })
  it('never shows LTV lower or health higher than it is', () => {
    expect(fmt.ltv(wad('914960000000000000'))).toBe('91.50%') // 91.496% rounds up
    const lltv = wad('915000000000000000')
    expect(fmt.ltv(wad('914960000000000000'), lltv)).toBe('91.496%') // near LLTV: one more decimal
    expect(fmt.ltv(wad('915000000000000000'), lltv)).toBe('91.500%')
    expect(fmt.ltv(wad('915000000000000001'), lltv)).toBe('91.501%') // above LLTV is visibly above
    expect(fmt.ltv(wad('800000000000000000'), lltv)).toBe('80.00%')
    expect(fmt.hf(wad('1000043700000000000'))).toBe('1.000') // near 1: three decimals, floored
    expect(fmt.hf(wad('999999999999999999'))).toBe('0.999')
    expect(fmt.hf(wad('1538900000000000000'))).toBe('1.53')
  })
  it('keeps tiny non-zero rates visible', () => {
    expect(fmt.pct(0.0000062)).toBe('0.00062%')
    expect(fmt.pct(0)).toBe('0.00%')
  })
  it('handles exact integers', () => {
    expect(roundWad(10n ** 18n, 18, 2, 'down')).toBe('1.00')
  })
})
