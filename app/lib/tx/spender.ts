import type { QueryClient } from '@tanstack/react-query'
import { erc4626Abi, isAddress, isAddressEqual, parseAbi, zeroAddress, type Address, type PublicClient } from 'viem'
import { chains, isMorphoIndexed, morphoAddresses } from '../chains'
import { deployments } from '../lending/euler'
import { cv } from '../leverage/euler/route'
import { vault as fluidVault, wsteth } from '../leverage/fluid/route'
import { markets, router, usdc, weth } from '../leverage/pool/route'
import type { ApiVault } from '../morpho-api/rest'
import { verifiedPoolAsset } from '../pool/read'
import type { AaveMarket } from '../protocols/aave'
import type { EarnRow } from '../protocols/earn'
import type { EulerVault } from '../protocols/euler'
import { fluidSide, type FluidVault } from '../protocols/fluid'
import { MOOLAH } from '../protocols/lista'
import { SPARK_SAVINGS } from '../protocols/savings'
import { SPARKLEND } from '../protocols/spark'

type Target = { chainId: number; token: Address; spender: Address }
type Directory<T> = { rows: T[] }
const same = (a: string | undefined, b: Address) => a?.toLowerCase() === b.toLowerCase()

// GA1 is the vault flow's normal spender. Other SDK adapters may have
// existing grants too. Only include adapter deployments on this chain.
export function otherBundlerAdapters(chainId: number) {
  const deployment = morphoAddresses(chainId)?.bundler3
  return Object.entries(deployment ?? {}).flatMap(([name, address]) =>
    name.endsWith('Adapter') && typeof address === 'string' && isAddress(address) && address !== zeroAddress
      ? [{ name: name[0].toUpperCase() + name.slice(1), address }] : [])
}

// Read the parsed protocol directories themselves. Neither route parameters,
// self-reported asset() nor the presence of an allowance establish membership.
export function knownSpender(cache: QueryClient, { chainId, token, spender }: Target) {
  if (!chains.some(c => c.id === chainId) || !isAddress(spender) || !isAddress(token) ||
      spender === zeroAddress || token === zeroAddress) return false
  const matches = (address?: string) => same(address, spender)
  const blue = morphoAddresses(chainId)
  if ([blue?.morpho, blue?.bundler3.generalAdapter1, MOOLAH[chainId]?.moolah, SPARKLEND[chainId]?.pool].some(matches)) return true
  if (otherBundlerAdapters(chainId).some(adapter => matches(adapter.address))) return true
  if (SPARK_SAVINGS[chainId]?.some(v => !v.bridgedAsset && matches(v.address))) return true
  // Fixed Ethereum leverage routes may be used without mounting any directory.
  if (chainId === 1) {
    if (matches(cv) && same(weth, token)) return true
    if (matches(fluidVault) && [wsteth, usdc].some(t => same(t, token))) return true
    if (matches(router) && [weth, wsteth, usdc].some(t => same(t, token))) return true
    if (matches(markets.aave.pool) && [weth, usdc].some(t => same(t, token))) return true
  }

  const aave = cache.getQueryData<{ markets: AaveMarket[] }>(['aave', 'markets', chainId])
  if (aave?.markets.some(m => m.chain.chainId === chainId && matches(m.address) &&
      m.supplyReserves.some(r => same(r.underlyingToken.address, token)))) return true
  const fluid = cache.getQueryData<Directory<FluidVault>>(['fluid', 'vaults', chainId])
  if (fluid?.rows.some(v => matches(v.address) && [true, false].some(side => same(fluidSide(v, side).address, token)))) return true
  const euler = cache.getQueryData<Directory<EulerVault>>(['euler', 'vaults', chainId])
  if (euler?.rows.some(v => v.chainId === chainId && matches(v.address) && same(v.asset.address, token))) return true
  for (const protocol of ['fluid', 'lista', 'euler']) {
    const earn = cache.getQueryData<Directory<EarnRow>>(['earn', protocol, chainId])
    if (earn?.rows.some(v => v.chainId === chainId && v.protocol === protocol &&
        matches(v.address) && same(v.asset?.address, token))) return true
  }
  return isMorphoIndexed(chainId) && ['v1', 'v2'].some(version =>
    cache.getQueryData<Directory<ApiVault>>(['morpho-api', 'vaults', 'all', version])?.rows
      .some(v => v.chainId === chainId && matches(v.address) && same(v.asset, token)))
}

const factoryAbi = parseAbi([
  'function isMetaMorpho(address) view returns (bool)',
  'function isVaultV2(address) view returns (bool)',
  'function isProxy(address) view returns (bool)',
])

export type Registry = 'aave' | 'spark' | 'morpho' | 'euler'
export const registryKey = ({ chainId, token, spender }: Target, registry: Registry) =>
  ['spender-registry', chainId, token.toLowerCase(), spender.toLowerCase(), registry] as const

export async function checkRegistry(client: PublicClient, registry: Registry, { chainId, spender, token }: Target, account?: Address) {
  if (!isAddress(spender) || !isAddress(token) || spender === zeroAddress || token === zeroAddress) return false
  if (registry === 'aave' || registry === 'spark') {
    if (!account) return false
    await verifiedPoolAsset(client, chainId, registry, spender, token, account)
    return true
  }
  const check = (address: Address | undefined, functionName: 'isProxy' | 'isMetaMorpho' | 'isVaultV2') =>
    address && client.readContract({ address, abi: factoryAbi, functionName, args: [spender] }).catch(() => false)
  const blue = morphoAddresses(chainId)
  const registered = registry === 'euler' ? await check(deployments[chainId]?.[1], 'isProxy')
    : (await Promise.all([
      check(blue?.metaMorphoFactory, 'isMetaMorpho'),
      check(blue?.vaultV2Factory, 'isVaultV2'),
      // MetaMorpho 1.0, as in blue-sdk-viem fetch/Vault.
      (chainId === 1 || chainId === 8453) && check('0xA9c3D3a366466Fa809d1Ae982Fb2c46E5fC41101', 'isMetaMorpho'),
    ])).some(Boolean)
  return !!registered && isAddressEqual(token, await client.readContract({ address: spender, abi: erc4626Abi, functionName: 'asset' }))
}

// A prior registry result selects the check to repeat. It cannot authorize a send.
export function registryFor(cache: QueryClient, target: Target) {
  return (['aave', 'spark', 'morpho', 'euler'] as const).find(source =>
    cache.getQueryData(registryKey(target, source)) === true)
}

export function canRevoke(cache: QueryClient, target: Target) {
  return knownSpender(cache, target) || !!registryFor(cache, target)
}
