import { expect, it } from 'vitest'
import { chainCapabilities, chains, hasMorpho, isReadOnlyChain, requireMorpho } from '../chains'
import { usdc } from '../leverage/pool/route'
import { merklChainIds } from '../merkl/hooks'
import { AAVE_CHAINS } from './aave'
import { EULER_CHAINS } from './euler'
import { FLUID_CHAINS } from './fluid'
import { MOOLAH } from './lista'
import { lens } from './positions/euler'
import { resolver } from './positions/fluid'
import { SPARK_SAVINGS } from './savings'
import { SPARKLEND } from './spark'
import { marketActionsEnabled, vaultActionsEnabled } from './verified'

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

it('keeps the original 16 networks and their lending and earn deployments enabled', () => {
  const ids = chains.map(chain => chain.id)
  expect(new Set(ids.filter(id => !isReadOnlyChain(id)))).toEqual(new Set([
    1, 10, 56, 130, 137, 143, 196, 480, 988, 999, 4217, 4663, 5042, 8453, 42161, 747474,
  ]))
  const baseline = {
    aave: [1, 10, 56, 137, 143, 196, 8453, 42161],
    spark: [1],
    lista: [1, 56, 4663],
    fluid: [1, 56, 137, 8453, 42161],
    euler: [1, 56, 130, 143, 8453, 42161],
  }
  for (const protocol of Object.keys(baseline) as (keyof typeof baseline)[]) {
    expect(new Set(ids.filter(id => marketActionsEnabled(protocol, id)))).toEqual(new Set(baseline[protocol]))
    if (protocol === 'spark' || protocol === 'aave') continue
    expect(new Set(ids.filter(id => vaultActionsEnabled(protocol, id, usdc)))).toEqual(new Set(baseline[protocol]))
  }
})

it('keeps original Spark ERC-4626 vaults enabled and excludes bridged tokens and Vault V2', () => {
  const enabled = Object.entries(SPARK_SAVINGS).flatMap(([chain, vaults]) =>
    vaults.filter(v => vaultActionsEnabled('spark', Number(chain), v.address.toLowerCase())).map(() => Number(chain)))
  expect(enabled).toEqual([1, 1, 10, 130, 8453, 42161])
  expect(vaultActionsEnabled('spark', 1, usdc)).toBe(false)
})
