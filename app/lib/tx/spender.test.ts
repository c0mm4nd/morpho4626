import { QueryClient } from '@tanstack/react-query'
import { type Address, type PublicClient, zeroAddress } from 'viem'
import { expect, it, vi } from 'vitest'
import { requireMorpho } from '../chains'
import { checkRegistry, knownSpender } from './spender'

const spender: Address = '0x2222222222222222222222222222222222222222'
const token: Address = '0x3333333333333333333333333333333333333333'
const target = { chainId: 9745, token, spender }

it('requires a matching Fluid directory entry on Plasma, including the underlying asset', () => {
  const cache = new QueryClient()
  const key = ['earn', 'fluid', target.chainId]
  expect(knownSpender(cache, target)).toBe(false)
  cache.setQueryData(key, { partial: true, rows: [] })
  expect(knownSpender(cache, target)).toBe(false)
  cache.setQueryData(key, { rows: [{ chainId: 9745, address: spender, protocol: 'fluid', asset: { address: token } }] })
  expect(knownSpender(cache, target)).toBe(true)
  expect(knownSpender(cache, { ...target, chainId: 1 })).toBe(false)
  expect(knownSpender(cache, { ...target, token: spender })).toBe(false)
  cache.removeQueries({ queryKey: key })
  expect(knownSpender(cache, target)).toBe(false)
})

it('matches Morpho listings by chain, vault and asset, independently of the GA1 deployment', () => {
  const cache = new QueryClient()
  const direct = { ...target, chainId: 1 }
  cache.setQueryData(['morpho-api', 'vaults', 'all', 'v1'], { rows: [{ chainId: 1, address: spender, asset: token }] })
  expect(knownSpender(cache, direct)).toBe(true)
  expect(knownSpender(cache, { ...direct, token: spender })).toBe(false)
  expect(knownSpender(cache, { ...direct, chainId: 56 })).toBe(false)
  const ga1 = requireMorpho(56).bundler3.generalAdapter1
  expect(knownSpender(cache, { ...direct, chainId: 56, spender: ga1 })).toBe(true)
  expect(knownSpender(cache, { ...target, spender: ga1 })).toBe(false)
  expect(knownSpender(cache, { ...target, chainId: 196, spender: zeroAddress })).toBe(false)
})

it.each(['morpho', 'euler'] as const)('checks a trusted %s factory before reading asset()', async registry => {
  const direct = { ...target, chainId: 1 }
  const readContract = vi.fn().mockResolvedValue(false)
  const client = { readContract } as unknown as PublicClient
  expect(await checkRegistry(client, registry, direct)).toBe(false)
  expect(readContract.mock.calls.every(([call]) => call.address !== spender)).toBe(true)
  const factory = registry === 'morpho' ? requireMorpho(1).metaMorphoFactory : '0x29a56a1b8214D9Cf7c5561811750D5cBDb45CC8e'
  let asset = spender
  readContract.mockImplementation(async ({ address, functionName }) => functionName === 'asset' ? asset : address === factory)
  expect(await checkRegistry(client, registry, direct)).toBe(false)
  asset = token
  expect(await checkRegistry(client, registry, direct)).toBe(true)
})
