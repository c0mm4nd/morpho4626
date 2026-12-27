import { expect, it } from 'vitest'
import { tokenSources } from './icons'

const address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const token = { symbol: 'USDC', address: address.toLowerCase(), chainId: 1 }
const cdn = 'https://cdn.morpho.org/assets/logos/usdc.svg'

it('prioritizes protocol images and checksums the Trust Wallet path on the asset network', () => {
  const logo_uri = 'https://example.org/asset.png'
  expect(tokenSources({ ...token, logo_uri })).toEqual([
    logo_uri, cdn,
    `https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/${address}/logo.png`,
    `https://token-icons.llamao.fi/icons/tokens/1/${token.address}`,
  ])
  expect(tokenSources({ ...token, logo_uri: cdn })).toEqual(tokenSources(token))
  expect(tokenSources({ ...token, chainId: 56 })[1]).toContain('/smartchain/')
})

it('skips placeholder URLs and handles incomplete metadata without inventing addresses', () => {
  expect(tokenSources({ symbol: 'A/B', logo_uri: 'https://images.aave.com/tokens/placeholder/A' }))
    .toEqual(['https://cdn.morpho.org/assets/logos/a%2Fb.svg'])
  expect(tokenSources({ address: 'bad address', chainId: 1 })).toEqual([])
  expect(tokenSources({ address, logo_uri: 'data:text/html,invalid' })).toEqual([])
})

it('uses real artwork for Aave placeholder images and the Tether currency sign', () => {
  expect(tokenSources({ symbol: 'USD₮0' })[0]).toBe('https://cdn.morpho.org/assets/logos/usdt0.svg')
  expect(tokenSources({ symbol: 'GHO', logo_uri: 'https://images.aave.com/tokens/placeholder/GHO' })[0]).toContain('/tokens/1/')
})
