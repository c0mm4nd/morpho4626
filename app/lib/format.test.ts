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
    expect(fmt.ltv(wad('915000000000000001'), lltv)).toBe('91.500001%') // above LLTV is visibly above
    expect(fmt.ltv(wad('800000000000000000'), lltv)).toBe('80.00%')
    expect(fmt.hf(wad('1000043700000000000'))).toBe('1.00004') // near 1: three decimals, floored
    expect(fmt.hf(wad('999999999999999999'))).toBe('0.999999')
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

describe('round-13 formatting', () => {
  it('rounds plain-number percentages half-up on the decimal value', () => {
    expect(fmt.pct(0.01005)).toBe('1.01%')
    expect(fmt.pct(0.02675)).toBe('2.68%')
  })
  it('treats effectively infinite health as ∞ everywhere and floors the rest', () => {
    expect(fmt.hf(10n ** 31n)).toBe('∞')
    expect(fmt.hf(1_499_999_999_999_999_999n)).toBe('1.499999')
    expect(fmt.hf(1_499_999_999_999_999_999n, 5)).toBe('1.499999')
  })
})

it('keeps exact risk limits including Euler 9999 bp and sub-bp WADs', () => {
  expect(fmt.limit(9999 / 10000)).toBe('99.99%')
  expect(fmt.limit(0.999999)).toBe('99.9999%')
  expect(fmt.limit(0.075)).toBe('7.5%')
  expect(fmt.limit(0.225)).toBe('22.5%')
  expect(fmt.limit(0.915)).toBe('91.5%')
  expect(fmt.limit(999999999999999999n)).toBe('99.9999999999999999%')
  expect(fmt.limit(1n)).toBe('0.0000000000000001%')
})

it('keeps the custom LTV boundary exact to one WAD unit', () => {
  const cap = 829094744321340511n
  for (const delta of [-1n, 0n, 1n]) {
    expect(fmt.ltv(cap + delta, undefined, undefined, cap)).toBe(fmt.wadPct(cap + delta, 16))
  }
})
