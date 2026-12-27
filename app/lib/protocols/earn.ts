import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { erc4626Abi, formatUnits, getAddress, parseUnits, type Address } from 'viem'
import { z } from 'zod'
import type { Rewards } from '@/lib/merkl/hooks'
import { useChainReads, useOnchainTokensMulti } from '@/lib/morpho-api/onchain'
import { useVaultRows, type RowData, type VaultRow } from '@/lib/morpho-api/rows'
import { chainKey } from '@/lib/morpho-api/onchain'
import { useAaveLendingRows } from './aave'
import { eulerVaultPages, EULER_CHAINS } from './euler'
import { FLUID_API, FLUID_CHAINS } from './fluid'
import { LISTA_API, MOOLAH } from './lista'
import { address as addr, decimals, numeric as num, collectPages, parseEach, uniqueRows, uint } from './parse'
import { bridgedAssets, savingsAbi, SPARK_SAVINGS } from './savings'
import type { ProtocolId, TokenRef } from './types'

/** One row in the unified Vaults (earn) table: deposit an asset, earn a yield. ERC-4626 vaults and Aave reserves. */
export type EarnRow = {
  protocol: ProtocolId
  chainId: number
  key: string
  href: string
  address: Address
  name: string
  symbol?: string
  /** Morpho V1 / V2, Euler EVK / Earn, Fluid fToken, Spark Savings… */
  kind: string
  asset?: TokenRef
  curator?: { id: string; name: string; image?: string }
  totalAssets?: bigint
  tvlUsd: number | null
  apy?: number | null
  /** Performance fee as a ratio, when the protocol has one. */
  fee?: number
  rewards?: Rewards
  incentives?: { symbol: string; apy: number }[]
  data: RowData
  morpho?: VaultRow
}

export const matchesFee = (fee: number | undefined, maxFee: number | undefined) =>
  maxFee == null || (fee != null && fee <= maxFee)

export function morphoToEarnRow(v: VaultRow): EarnRow {
  return {
    protocol: 'morpho',
    chainId: v.chainId,
    key: `morpho:${chainKey(v.chainId, v.address)}`,
    href: `/vaults/${v.chainId}/${v.address}`,
    address: v.address,
    name: v.name,
    symbol: v.symbol,
    kind: v.version === 'v1' ? 'MetaMorpho V1' : 'Vault V2',
    asset: v.assetToken ? { address: v.asset, symbol: v.assetToken.symbol ?? null, decimals: v.assetToken.decimals, logo: v.assetToken.logo_uri ?? undefined } : undefined,
    curator: v.curatorInfo ? { id: v.curatorInfo.curator_id, name: v.curatorInfo.name, image: v.curatorInfo.image_url ?? undefined } : undefined,
    totalAssets: v.totalAssets,
    tvlUsd: v.tvlUsd,
    apy: v.apy,
    fee: v.performanceFee == null ? undefined : Number(formatUnits(v.performanceFee, 18)),
    rewards: v.rewards,
    data: v.data,
    morpho: v,
  }
}

const amount = (raw: string | undefined) => {
  try {
    return raw == null ? undefined : BigInt(raw)
  } catch {
    return undefined
  }
}
const get = async (url: string, signal?: AbortSignal) => {
  const response = await fetch(url, { signal, headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`${new URL(url).host} ${response.status}`)
  return response.json() as Promise<unknown>
}

type EarnList = { rows: EarnRow[]; partial?: boolean }

type Source = { rows: EarnRow[]; isLoading: boolean; failed: number[]; error: Error | null; retry: (chainIds: number[]) => void }

/** One query per chain for a REST source; a chain's failure is reported, never blanks the others. */
function usePerChain(name: string, chainIds: number[], load: (chainId: number, signal: AbortSignal) => Promise<EarnList>): Source {
  const client = useQueryClient()
  const combine = useCallback((results: { data?: EarnList; isPending: boolean; isError: boolean; error: Error | null; fetchStatus: string }[]) => ({
    rows: results.flatMap((r) => r.data?.rows ?? []),
    isLoading: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    failed: chainIds.filter((_, i) => results[i]?.isError || results[i]?.data?.partial),
    error: results.length > 0 && results.every((r) => r.isError) ? results[0]!.error : null,
  }), [chainIds])
  const result = useQueries({
    queries: chainIds.map((chainId) => ({
      queryKey: ['earn', name, chainId],
      queryFn: ({ signal }: { signal: AbortSignal }) => load(chainId, signal),
      staleTime: 60_000,
      retry: 1,
    })),
    combine,
  })
  return { ...result, retry: (ids) => ids.forEach((id) => void client.refetchQueries({ queryKey: ['earn', name, id] })) }
}

// ---- Lista vaults (MetaMorpho forks on Moolah) ----
const listaVault = z.object({
  // Lista deposits are decimal asset amounts. Vault APY and performance fee are ratios.
  address: addr, name: z.string(), apy: num, depositsUsd: num, deposits: z.string().regex(/^\d+(\.\d+)?$/), asset: addr, assetSymbol: z.string(),
  chain: z.string().optional(), zone: z.number().optional(),
  emissionDetail: z.record(z.string(), z.object({ apy: num })).optional(),
  assetIcon: z.string().nullable().optional(), curator: z.string().nullable().optional(), curatorIcon: z.string().nullable().optional(), fee: num.optional(),
})
export async function loadLista(chainId: number, signal: AbortSignal): Promise<EarnList> {
  // The vault endpoint takes a single zone. Alpha and Aster vaults are separate lists on BSC.
  const zones = chainId === 56 ? [0, 1, 4] : [0]
  const lists = await Promise.allSettled(zones.map((zone) => listaZone(chainId, zone, signal)))
  const rows = lists.flatMap((r) => r.status === 'fulfilled' ? r.value.rows : [])
  if (lists.every((r) => r.status === 'rejected')) throw new Error('Lista vault lists unavailable')
  const result = uniqueRows(rows, (r) => r.key)
  return { rows: result.rows, partial: result.partial || lists.some((r) => r.status === 'rejected' || r.value.partial) }
}

async function listaZone(chainId: number, zone: number, signal: AbortSignal): Promise<EarnList> {
  const { rows, partial } = await collectPages(async (_, page) => {
    const body = z.object({ data: z.object({ total: z.number().int().nonnegative(), list: z.array(z.unknown()) }) }).parse(await get(`${LISTA_API}/api/moolah/vault/list?chain=${MOOLAH[chainId]!.key}&zone=${zone}&page=${page}&pageSize=50`, signal))
    return { data: body.data.list, meta: { total: body.data.total } }
  }, listaVault.refine((v) => (v.chain == null || v.chain === MOOLAH[chainId]!.key) && (v.zone == null || v.zone === zone)), (v) => v.address, 50, 20)
  return { partial, rows: rows.map((v) => {
    const address = getAddress(v.address)
    return {
      protocol: 'lista', chainId, key: `lista:${chainKey(chainId, address)}`, href: `/earn/lista/${chainId}/${address}`, address,
      name: v.name, kind: 'Lista vault',
      // Decimals are filled in from the token contract (the API does not give them).
      asset: { address: getAddress(v.asset), symbol: v.assetSymbol, decimals: -1, logo: v.assetIcon ?? undefined },
      curator: v.curator ? { id: `lista:${v.curator.toLowerCase()}`, name: v.curator, image: v.curatorIcon ?? undefined } : undefined,
      tvlUsd: v.depositsUsd, apy: v.apy, fee: v.fee, data: 'ready',
      incentives: Object.entries(v.emissionDetail ?? {}).map(([symbol, { apy }]) => ({ symbol, apy })),
      listaDeposits: v.deposits,
    }
  }) }
}

// ---- Fluid fTokens ----
const fToken = z.object({
  address: addr, name: z.string(), symbol: z.string(), totalAssets: uint,
  asset: z.object({ address: addr, symbol: z.string(), decimals, price: num.optional().nullable(), logoUrl: z.string().nullable().optional() }),
  /** Hundredths of a percent (501 = 5.01%), supply + rewards. */
  totalRate: num, rewardsRate: num.optional(),
})
async function loadFluid(chainId: number, signal: AbortSignal): Promise<EarnList> {
  const body = await get(`${FLUID_API}/v2/lending/${chainId}/tokens`, signal)
  const list = Array.isArray(body) ? body : (body as { data?: unknown }).data
  const rows = parseEach(fToken, list).map((t) => {
    const address = getAddress(t.address)
    const totalAssets = amount(t.totalAssets)
    return {
      protocol: 'fluid' as const, chainId, key: `fluid:${chainKey(chainId, address)}`, href: `/earn/fluid/${chainId}/${address}`, address,
      name: t.name, symbol: t.symbol, kind: 'Fluid fToken',
      asset: { address: getAddress(t.asset.address), symbol: t.asset.symbol, decimals: t.asset.decimals, logo: t.asset.logoUrl ?? undefined },
      totalAssets,
      tvlUsd: totalAssets != null && t.asset.price != null ? (Number(totalAssets) / 10 ** t.asset.decimals) * t.asset.price : null,
      incentives: t.rewardsRate ? [{ symbol: 'Included in total', apy: t.rewardsRate / 10000 }] : undefined,
      apy: t.totalRate / 10_000, data: 'ready' as const,
    }
  })
  return { rows, partial: Array.isArray(list) && rows.length !== list.length }
}

// ---- Euler: EVK vaults open for lending + Euler Earn vaults ----
const eulerEarn = z.object({
  chainId: z.number(), address: addr, name: z.string(), symbol: z.string(), vaultType: z.string(),
  asset: z.object({ address: addr, symbol: z.string().nullish(), decimals }),
  totalAssets: uint, totalSupplyUsd: num.nullable(), supplyApy: num,
  visibility: z.object({ explorableLend: z.boolean().optional() }).optional(),
})
export async function loadEuler(chainId: number, signal: AbortSignal): Promise<EarnList> {
  // The V3 Earn endpoint returns zero vaults on Unichain. EVK still provides deposits there.
  const paths = ['evk/vaults', 'earn/vaults'] as const
  const lists = await Promise.allSettled(paths.filter((path) => path !== 'earn/vaults' || chainId !== 130).map((path) =>
    eulerVaultPages(chainId, path, eulerEarn, signal)))
  const vaults = lists.flatMap((r) => r.status === 'fulfilled' ? r.value.rows : [])
  const result = uniqueRows(vaults, (v) => v.address)
  const partial = result.partial || lists.some((r) => r.status === 'rejected' || r.value.partial)
  return { partial, rows: result.rows.filter((v) => v.visibility?.explorableLend).map((v) => {
    const address = getAddress(v.address)
    return {
      protocol: 'euler', chainId, key: `euler:${chainKey(chainId, address)}`, href: `/earn/euler/${chainId}/${address}`, address,
      name: v.name.replace(/^EVK Vault /, ''), symbol: v.symbol, kind: v.vaultType === 'earn' ? 'Euler Earn' : 'Euler EVK',
      asset: { address: getAddress(v.asset.address), symbol: v.asset.symbol ?? null, decimals: v.asset.decimals },
      totalAssets: amount(v.totalAssets), tvlUsd: v.totalSupplyUsd, apy: v.supplyApy / 100, data: 'ready',
    }
  }) }
}

// ---- Spark Savings ----
const SECONDS_PER_YEAR = 31_536_000

function useSparkSavings(chainIds: number[]): Source {
  const vaults = useMemo(() => chainIds.flatMap((chainId) => (SPARK_SAVINGS[chainId] ?? []).map((v) => ({ chainId, ...v }))), [chainIds])
  const calls = useMemo(() => vaults.flatMap((v) => [
    v.bridgedAsset
      ? { chainId: v.chainId, address: v.oracle!, abi: savingsAbi, functionName: 'getConversionRate' }
      : { chainId: v.chainId, address: v.address, abi: erc4626Abi, functionName: 'asset' },
    { chainId: v.chainId, address: v.address, abi: erc4626Abi, functionName: v.bridgedAsset ? 'totalSupply' : 'totalAssets' },
    { chainId: v.chainId, address: v.oracle ?? v.address, abi: savingsAbi, functionName: v.v2 ? 'vsr' : v.oracle ? 'getSSR' : 'ssr' },
  ]), [vaults])
  const reads = useChainReads('spark-savings', calls, 60_000)
  const assets = useMemo(() => vaults.map((v, i) => {
    if (v.bridgedAsset) return { chainId: v.chainId, address: v.bridgedAsset }
    const asset = reads.data[i * 3]
    return asset?.status === 'success' ? { chainId: v.chainId, address: asset.result as Address } : undefined
  }), [vaults, reads.data])
  const tokens = useOnchainTokensMulti(assets)
  const rows = useMemo(() => vaults.map((v, i): EarnRow => {
    const asset = assets[i]
    const meta = asset ? tokens.get(chainKey(asset.chainId, asset.address)) : undefined
    const total = reads.data[i * 3 + 1]
    const ssr = reads.data[i * 3 + 2]
    const rate = reads.data[i * 3]
    const raw = total?.status === 'success' ? (total.result as bigint) : undefined
    const totalAssets = v.bridgedAsset && raw != null
      ? bridgedAssets(raw, rate?.status === 'success' ? rate.result as bigint : undefined) : raw
    return {
      protocol: 'spark', chainId: v.chainId, key: `spark:${chainKey(v.chainId, v.address)}`, href: `/earn/spark/${v.chainId}/${v.address}`, address: v.address,
      name: v.name, kind: v.v2 ? 'Spark Vault V2' : v.bridgedAsset ? 'Bridged sUSDS' : 'Spark Savings',
      asset: asset && meta ? { address: asset.address, symbol: meta.symbol ?? null, decimals: meta.decimals, logo: meta.logo_uri ?? undefined } : undefined,
      totalAssets,
      // Only dollar stablecoins are approximated at par. spETH holds WETH.
      tvlUsd: totalAssets != null && meta && /^(USDS|USDC|USDG|USD[T₮]0?|PYUSD)$/i.test(meta.symbol ?? '') ? Number(formatUnits(totalAssets, meta.decimals)) : null,
      // SSR and VSR are per-second rates in rays.
      apy: ssr?.status === 'success' ? (Number(formatUnits(ssr.result as bigint, 27)) ** SECONDS_PER_YEAR) - 1 : undefined,
      data: reads.pendingChains.includes(v.chainId) || tokens.pendingChains.includes(v.chainId) ? 'loading' : totalAssets != null && meta ? 'ready' : 'missing',
    }
  }), [vaults, assets, tokens, reads.data, reads.pendingChains])
  return {
    rows, isLoading: reads.pendingChains.length > 0 || tokens.pendingChains.length > 0,
    failed: chainIds.filter((id) => !tokens.pendingChains.includes(id) && rows.some((r) =>
      r.chainId === id && (r.data === 'missing' || (r.data === 'ready' && r.apy == null)))),
    error: null, retry: (ids) => { reads.retry(ids); tokens.refetch(ids) },
  }
}

const none: number[] = []

/** Every protocol's earn vaults for the chosen chains. */
export function useEarnRows(chainIds: number[], apyFor: (vault: { key: string; tvlUsd: number | null }) => boolean, only?: ProtocolId) {
  const morpho = useVaultRows(only && only !== 'morpho' ? none : chainIds, apyFor)
  const listaApi = usePerChain('lista', useMemo(() => only && only !== 'lista' ? none : chainIds.filter((id) => MOOLAH[id]), [chainIds, only]), loadLista)
  const fluid = usePerChain('fluid', useMemo(() => only && only !== 'fluid' ? none : chainIds.filter((id) => FLUID_CHAINS.includes(id)), [chainIds, only]), loadFluid)
  const euler = usePerChain('euler', useMemo(() => only && only !== 'euler' ? none : chainIds.filter((id) => EULER_CHAINS.includes(id)), [chainIds, only]), loadEuler)
  const spark = useSparkSavings(only && only !== 'spark' ? none : chainIds)
  const morphoRows = useMemo(() => morpho.rows.map(morphoToEarnRow), [morpho.rows])
  // Lista's API omits asset decimals: read them on-chain.
  const listaTokens = useOnchainTokensMulti(listaApi.rows.map((r) => (r.asset ? { chainId: r.chainId, address: r.asset.address as Address } : undefined)))
  const lista: Source = {
    ...listaApi, isLoading: listaApi.isLoading || listaTokens.pendingChains.length > 0,
    failed: [...new Set([...listaApi.failed, ...[...listaTokens.failed].map((key) => Number(key.split(':')[0]))])],
    retry: (ids) => { listaApi.retry(ids); listaTokens.refetch(ids) },
  }
  const listaRows = useMemo(() => lista.rows.map((r) => {
    const meta = r.asset ? listaTokens.get(chainKey(r.chainId, r.asset.address)) : undefined
    if (!meta || !r.asset) return { ...r, asset: undefined }
    // Deposits come as a decimal string in asset units; convert once the decimals are known.
    const deposits = (r as EarnRow & { listaDeposits?: string }).listaDeposits
    let totalAssets: bigint | undefined
    try {
      const [whole, fraction = ''] = (deposits ?? '').split('.')
      totalAssets = whole ? parseUnits(fraction ? `${whole}.${fraction.slice(0, meta.decimals)}` : whole, meta.decimals) : undefined
    } catch {
      totalAssets = undefined
    }
    return { ...r, asset: { ...r.asset, decimals: meta.decimals }, totalAssets }
  }), [lista.rows, listaTokens])
  const reserves = useAaveLendingRows(only && only !== 'aave' ? none : chainIds)
  const aaveRows = useMemo(() => reserves.rows.flatMap((r): EarnRow[] => {
    const token = r.aave?.aToken
    if (!token) return []
    const address = getAddress(token.address)
    return [{
      protocol: 'aave', chainId: r.chainId, key: `aave:${chainKey(r.chainId, address)}`, address,
      href: r.href, name: `${token.name} · ${r.venue}`, symbol: token.symbol, kind: 'Aave aToken',
      asset: r.loan, totalAssets: r.supplyAssets, tvlUsd: r.supplyUsd, apy: r.supplyApy, data: r.data,
    }]
  }), [reserves.rows])
  const aave: Source = { ...reserves, rows: aaveRows, failed: reserves.incomplete.map((r) => r.chainId) }
  const others = { aave, lista, fluid, euler, spark } as const
  const rows = useMemo(() => [...morphoRows, ...aaveRows, ...listaRows, ...fluid.rows, ...euler.rows, ...spark.rows], [morphoRows, aaveRows, listaRows, fluid.rows, euler.rows, spark.rows])
  const loadingProtocols = (Object.entries(others) as [ProtocolId, Source][]).filter(([, s]) => s.isLoading).map(([p]) => p)
  if (morpho.isLoading) loadingProtocols.unshift('morpho')
  return {
    ...morpho,
    morphoRows: morpho.rows,
    rows,
    isLoading: rows.length === 0 && loadingProtocols.length > 0,
    loadingProtocols,
    failed: (Object.entries(others) as [ProtocolId, Source][]).filter(([, s]) => s.error && s.rows.length === 0 && !s.failed.length).map(([protocol, s]) => ({ protocol, error: s.error! })),
    partial: (Object.entries(others) as [ProtocolId, Source][]).filter(([, s]) => s.failed.length > 0).map(([protocol, s]) => ({ protocol, chainIds: s.failed })),
    retryProtocol: (protocol: ProtocolId, ids: number[]) => (protocol === 'morpho' ? morpho.retry(ids) : others[protocol as keyof typeof others]?.retry(ids)),
  }
}
