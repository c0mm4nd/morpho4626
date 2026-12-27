import { expect, it } from 'vitest'
import { chainCapabilities, chains, hasMorpho, isReadOnlyChain, requireMorpho } from '../chains'
import { markets, usdc } from '../leverage/pool/route'
import { merklChainIds } from '../merkl/hooks'
import { AAVE_CHAINS } from './aave'
import { EULER_CHAINS } from './euler'
import { FLUID_CHAINS } from './fluid'
import { MOOLAH } from './lista'
import { lens } from './positions/euler'
import { resolver } from './positions/fluid'
import { SPARK_SAVINGS } from './savings'
import { SPARKLEND } from './spark'
import { verifiedMarket, verifiedVault } from './verified'

it('keeps wallet and discovery coverage aligned with the union of indexed protocols', () => {
  const ids = chains.map(({ id }) => id)
  const deployments = [MOOLAH, SPARKLEND, SPARK_SAVINGS].flatMap((registry) => Object.keys(registry).map(Number))
  expect(new Set(ids)).toEqual(new Set([...ids.filter(hasMorpho), ...AAVE_CHAINS, ...EULER_CHAINS, ...FLUID_CHAINS, ...deployments]))
  expect(new Set(ids).size).toBe(ids.length)
  expect(Object.keys(lens).map(Number)).toEqual(EULER_CHAINS)
  expect(Object.keys(resolver).map(Number)).toEqual(FLUID_CHAINS)
  expect(EULER_CHAINS).not.toContain(5042)
  expect(merklChainIds).not.toContain(1088)
  expect(merklChainIds).not.toContain(324)
  expect(merklChainIds).toContain(100)
})

it('does not infer Morpho or write support from the wallet or SDK registry', () => {
  const added = [100, 146, 324, 1088, 1868, 4326, 5000, 9745, 42220, 43114, 57073, 59144, 534352]
  for (const id of added) {
    expect(AAVE_CHAINS).toContain(id)
    expect(isReadOnlyChain(id)).toBe(true)
  }
  for (const id of [...added, 56, 424242]) {
    expect(hasMorpho(id)).toBe(false)
    expect(() => requireMorpho(id)).toThrow(/unavailable/)
    expect(chainCapabilities(id)).toEqual({ leverage: false, swap: false })
  }
})

it('matches a complete verified market key, including chain, pool and underlying', () => {
  expect(verifiedMarket(`aave:1:${markets.aave.pool}:${usdc}`)).toBe(true)
  expect(verifiedMarket(`aave:100:${markets.aave.pool}:${usdc}`)).toBe(false)
  expect(verifiedMarket(`spark:100:${SPARKLEND[100]!.pool}:${usdc}`)).toBe(false)
  expect(verifiedMarket(`aave:1:${markets.aave.pool}:${markets.aave.aToken}`)).toBe(false)
  for (const [chain, vaults] of Object.entries(SPARK_SAVINGS)) {
    for (const v of vaults) expect(verifiedVault(`spark:${chain}:${v.address}`)).toBe(chain === '1' && !v.v2)
  }
})
