import { describe, expect, it } from 'vitest'
import { facetOptions, inTokenList, qualifyTokens } from './FacetedFilter'

const weth = '0x4200000000000000000000000000000000000006'
const rows = [{ chainId: 8453, token: weth, symbol: 'WETH' }, { chainId: 10, token: weth, symbol: 'WETH' }, { chainId: 1, token: '0xa0b8', symbol: 'USDC' }]
const key = (r: (typeof rows)[number]) => `${r.chainId}:${r.token}`

describe('token facets', () => {
  it('keeps the same address on two chains apart', () => {
    const options = facetOptions(rows, rows, key, (r) => r.symbol)
    expect(options.map((o) => o.value).sort()).toEqual(['10:' + weth, '1:0xa0b8', '8453:' + weth].sort())
  })
  it('treats a legacy plain address as selecting every chain, not as stale', () => {
    const options = facetOptions(rows, rows, key, (r) => r.symbol, undefined, [weth.toUpperCase().replace('0X', '0x')])
    expect(options.some((o) => o.stale)).toBe(false)
    expect(inTokenList([weth], 10, weth)).toBe(true)
    expect(inTokenList([`8453:${weth}`], 10, weth)).toBe(false)
  })
  it('qualifies plain addresses only for a single-chain scope', () => {
    expect(qualifyTokens([weth], [8453])).toEqual([`8453:${weth}`])
    expect(qualifyTokens([weth], [1, 8453])).toEqual([weth])
  })
  it('keeps unknown selections visible as stale', () => {
    expect(facetOptions(rows, rows, key, (r) => r.symbol, undefined, ['0xdead']).at(-1)).toMatchObject({ value: '0xdead', stale: true, count: 0 })
  })
})
