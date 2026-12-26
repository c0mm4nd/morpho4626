import { describe, expect, it } from 'vitest'
import { claimKey, rememberClaimed, rememberedClaims } from './claimed'

describe('remembered Merkl claims', () => {
  it('keys by chain, account and token, case-insensitively', () => {
    expect(claimKey(1, '0xAbC', '0xDeF')).toBe('1:0xabc:0xdef')
    expect(claimKey(1, '0xabc', '0xdef')).not.toBe(claimKey(8453, '0xabc', '0xdef'))
  })
  it('only ever raises a remembered amount (works without localStorage)', () => {
    const key = claimKey(1, '0xa', '0xt')
    rememberClaimed([{ key, amount: 100n }])
    rememberClaimed([{ key, amount: 40n }])
    expect(rememberedClaims()[key]).toBe('100')
    rememberClaimed([{ key, amount: 250n }])
    expect(rememberedClaims()[key]).toBe('250')
  })
})

describe('merging remembered claims across tabs', () => {
  it('keeps the per-key maximum and never drops keys', async () => {
    const { mergeClaims } = await import('./claimed')
    const tab1 = { a: '100', b: '5' }
    const tab2 = { a: '40', c: '7' }
    expect(mergeClaims(tab1, tab2)).toEqual({ a: '100', b: '5', c: '7' })
    expect(mergeClaims(tab2, tab1)).toEqual({ a: '100', b: '5', c: '7' })
  })
})
