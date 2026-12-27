import { expect, it } from 'vitest'
import { chainCapabilities, chains, hasMorpho, isMorphoIndexed, isReadOnlyChain, requireMorpho } from '../chains'
import { usdc } from '../leverage/pool/route'
import baseline from './scope-96a5b2f.json'
import { merklChainIds } from '../merkl/hooks'
import { AAVE_CHAINS } from './aave'
import { EULER_CHAINS } from './euler'
import { FLUID_CHAINS } from './fluid'
import { MOOLAH } from './lista'
import { lens } from './positions/euler'
import { resolver } from './positions/fluid'
import { SPARK_SAVINGS } from './savings'
import { SPARKLEND } from './spark'
import { protocolIds } from './types'
import { marketActionsEnabled, vaultActionsEnabled } from './verified'

it('keeps wallet and discovery coverage aligned with the union of indexed protocols', () => {
  const ids = chains.map(({ id }) => id)
  const deployments = [MOOLAH, SPARKLEND, SPARK_SAVINGS].flatMap((registry) => Object.keys(registry).map(Number))
  expect(new Set(ids)).toEqual(new Set([...ids.filter(isMorphoIndexed), ...AAVE_CHAINS, ...EULER_CHAINS, ...FLUID_CHAINS, ...deployments]))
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
  for (const id of [...added, 424242]) {
    expect(hasMorpho(id)).toBe(false)
    expect(() => requireMorpho(id)).toThrow(/unavailable/)
    expect(chainCapabilities(id)).toEqual({ leverage: false, swap: false })
  }
})

// Independent snapshot exported from 96a5b2f using its discovery registries
// and SDK addresses. This intersection excludes direct pages, approvals and calldata.
it('matches discovered action gates, Blue and GA1 addresses and route flags on the 16 original chains', () => {
  const scope = chains.filter(({ id }) => !isReadOnlyChain(id)).map(({ id }) => {
    const supported = {
      aave: AAVE_CHAINS.includes(id), lista: !!MOOLAH[id], euler: EULER_CHAINS.includes(id),
      fluid: FLUID_CHAINS.includes(id), spark: !!SPARKLEND[id],
    }
    const protocols = (Object.keys(supported) as (keyof typeof supported)[]).filter(p => supported[p])
    const market = protocols.filter(p => marketActionsEnabled(p, id))
    const vault = protocols.filter(p => p !== 'spark' && vaultActionsEnabled(p, id, '0x0'))
    const spark = (SPARK_SAVINGS[id] ?? []).filter(v => vaultActionsEnabled('spark', id, v.address))
      .map(v => v.address).sort()
    const { morpho, bundler3 } = requireMorpho(id)
    return { id, market, vault, spark, ...chainCapabilities(id), morpho, ga1: bundler3.generalAdapter1 }
  })
  expect(vaultActionsEnabled('spark', 1, usdc)).toBe(false)
  expect(scope.sort((a, b) => a.id - b.id)).toEqual(baseline)
})

it('keeps action gates closed outside the baseline even for protocols absent from discovery', () => {
  for (const { id } of chains) {
    const row = baseline.find(chain => chain.id === id)
    for (const protocol of protocolIds) {
      if (!row?.market.includes(protocol)) expect(marketActionsEnabled(protocol, id)).toBe(false)
      if (!row?.vault.includes(protocol)) expect(vaultActionsEnabled(protocol, id, usdc)).toBe(false)
    }
  }
})

it('retains Blue and Bundler3 deployments on BNB without enabling API indexing', () => {
  expect(isMorphoIndexed(56)).toBe(false)
  expect(hasMorpho(56)).toBe(true)
  expect(requireMorpho(56)).toMatchObject({
    morpho: '0x01b0Bd309AA75547f7a37Ad7B1219A898E67a83a',
    bundler3: {
      bundler3: '0x16D40b9DF1497468195BFAfeb2718e486E15bF91',
      generalAdapter1: '0x87c93660ECe6E68C6492EabBbBdbaafA102ae3a3',
    },
  })
  expect(chainCapabilities(56)).toEqual({ leverage: true, swap: false })
})
