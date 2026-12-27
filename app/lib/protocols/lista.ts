import { blueAbi } from '@morpho-org/blue-sdk-viem'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { getAddress, parseAbi, type Address, type Hex } from 'viem'
import { z } from 'zod'
import { useChainReads, useOnchainTokensMulti } from '@/lib/morpho-api/onchain'
import { isFirstLoad } from '@/lib/query'
import { address as addr, numeric as num, collectPages, parseEach, uint } from './parse'
import type { LendingRow, ProtocolRows } from './types'

/** Lista Lending (Moolah, a Morpho Blue fork). https://docs.bsc.lista.org/for-developer/lista-lending/smart-contract (BSC Core, Ethereum, Robinhood Chain). */
export const MOOLAH: Record<number, { moolah: Address; key: string }> = {
  56: { moolah: '0x8F73b65B4caAf64FBA2aF91cC5D4a2A1318E5D8C', key: 'bsc' },
  1: { moolah: '0xf820fB4680712CD7263a0D3D024D5b5aEA82Fd70', key: 'ethereum' },
  4663: { moolah: '0xE4153Eb04417bE05b8d6B2222E4Cdd8AE674ee76', key: 'robinhood' },
}
const chainOfKey = Object.fromEntries(Object.entries(MOOLAH).map(([id, d]) => [d.key, Number(id)]))

export const LISTA_API = 'https://api.lista.org'

/** Immutable market params (and API totals, display only), every chain in one call. */
const allMarketsSchema = z.object({
  data: z.array(z.unknown()),
})
const marketParamsSchema = z.object({
    id: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    loanToken: addr,
    collateralToken: addr,
    oracle: addr,
    irm: addr,
    lltv: uint.pipe(z.string().refine((v) => BigInt(v) <= 10n ** 18n)),
    fee: uint.optional(),
    chain: z.string(),
    zone: z.number().optional(),
})
/** Listed markets with Lista's display figures (APY, USD liquidity). */
const listSchema = z.object({
  data: z.object({
    total: z.number().int().nonnegative(),
    list: z.array(z.unknown()),
  }),
})
const listItemSchema = z.object({
  id: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  icon: z.string().nullish().catch(undefined),
  loanIcon: z.string().nullish().catch(undefined),
  liquidity: num,
  liquidityUsd: num,
  utilization: num,
  rate: num.optional(),
  supplyApy: num.optional(),
  chain: z.string(),
  zone: z.number().optional(),
  termType: num.pipe(z.union([z.literal(0), z.literal(1)])),
  terms: z.array(z.object({ termId: uint, duration: uint, apr: uint })).optional(),
  rewards: z.array(z.object({ name: z.string(), points: z.string() })).optional(),
  borrowEmissionDetail: z.array(z.object({ symbol: z.string(), apy: num })).optional(),
})

async function getJson<T extends z.ZodType>(path: string, schema: T, signal?: AbortSignal): Promise<z.infer<T>> {
  const response = await fetch(`${LISTA_API}${path}`, { signal, headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Lista API ${response.status} on ${path.split('?')[0]}`)
  return schema.parse(await response.json())
}

type Listed = z.infer<typeof listItemSchema>
export type ListaParams = z.infer<typeof marketParamsSchema> & Pick<Listed, 'rewards' | 'borrowEmissionDetail'> & {
  terms?: { id: string; days: number; apr: number }[]
}

// Lista's broker quotes a gross annual factor in ray. Duration is in seconds.
export function listaRates(item: Pick<Listed, 'termType' | 'terms' | 'rate'>, utilization: number, fee: bigint) {
  if (item.termType === 1 || item.terms?.length) {
    return { terms: (item.terms ?? []).map((t) => ({
      id: t.termId, days: Number(t.duration) / 86400, apr: Number(BigInt(t.apr) - 10n ** 27n) / 1e27,
    })) }
  }
  // Floating rate is a ratio. The broker's term-specific revenue cannot be allocated this way.
  return { borrowApy: item.rate, supplyApy: item.rate == null ? undefined : item.rate * utilization * (1 - Number(fee) / 1e18) }
}

const oracleAbi = parseAbi(['function peek(address) view returns (uint256)'])
export function listaPrice(item: Pick<Listed, 'liquidity' | 'liquidityUsd'>, peek?: bigint) {
  // Moolah's IOracle.peek(loanToken) returns USD × 1e8, including at 100% utilization.
  return item.liquidity > 0 && item.liquidityUsd > 0 ? item.liquidityUsd / item.liquidity : peek ? Number(peek) / 1e8 : null
}

export function fetchListed(chainKey: string, signal?: AbortSignal) {
  return collectPages(async (_, page) => {
    const { data } = await getJson(`/api/moolah/borrow/markets?chain=${chainKey}&zone=0,1,3,4,5,6&page=${page}&pageSize=50`, listSchema, signal)
    return { data: data.list, meta: { total: data.total } }
  }, listItemSchema.refine((m) => m.chain === chainKey), (m) => m.id, 50, 50)
}

export function useListaLendingRows(chainIds: number[]): ProtocolRows {
  const wanted = useMemo(() => chainIds.filter((id) => MOOLAH[id]).sort((a, b) => a - b), [chainIds])
  const params = useQuery({
    queryKey: ['lista', 'all-markets'],
    queryFn: ({ signal }) => getJson('/api/moolah/allMarkets', allMarketsSchema, signal),
    enabled: wanted.length > 0,
    staleTime: 10 * 60_000,
    retry: 1,
  })
  const client = useQueryClient()
  const combine = useCallback((results: { data?: Awaited<ReturnType<typeof fetchListed>>; isPending: boolean; fetchStatus: string; isError: boolean }[]) => ({
    data: results.flatMap((r) => r.data?.rows ?? []),
    pending: results.some(isFirstLoad),
    failed: wanted.filter((_, i) => results[i]?.isError || results[i]?.data?.partial),
  }), [wanted])
  const listed = useQueries({
    queries: wanted.map((id) => ({
      queryKey: ['lista', 'listed', id],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchListed(MOOLAH[id]!.key, signal),
      staleTime: 60_000, retry: 1,
    })),
    combine,
  })

  // /allMarkets omits some listed pairs (including Alpha). Resolve missing immutable params on Moolah.
  const byId = useMemo(() => new Map(parseEach(marketParamsSchema, params.data?.data ?? [])
    .map((m) => [`${m.chain}:${m.id.toLowerCase()}`, m])), [params.data])
  const waiting = isFirstLoad(params)
  const missing = useMemo(() => waiting ? [] : listed.data.filter((m) => !byId.has(`${m.chain}:${m.id.toLowerCase()}`)), [waiting, listed.data, byId])
  const extra = useChainReads('lista-params', useMemo(() => missing.map((m) => {
    const chainId = chainOfKey[m.chain]!
    return { chainId, address: MOOLAH[chainId]!.moolah, abi: blueAbi, functionName: 'idToMarketParams', args: [m.id] }
  }), [missing]), Infinity)
  const markets = useMemo(() => {
    const params = new Map(byId)
    missing.forEach((m, i) => {
      const read = extra.data[i]
      if (read?.status !== 'success') return
      const [loanToken, collateralToken, oracle, irm, lltv] = read.result as [Address, Address, Address, Address, bigint]
      params.set(`${m.chain}:${m.id.toLowerCase()}`, { id: m.id, chain: m.chain, loanToken, collateralToken, oracle, irm, lltv: String(lltv) })
    })
    return listed.data.flatMap((item) => {
      const chainId = chainOfKey[item.chain]
      const p = params.get(`${item.chain}:${item.id.toLowerCase()}`)
      if (chainId == null || !p) return []
      return [{ chainId, params: p, id: p.id as Hex, loan: getAddress(p.loanToken), collateral: getAddress(p.collateralToken), lltv: BigInt(p.lltv), api: item }]
    })
  }, [byId, listed.data, missing, extra.data])

  const calls = useMemo(() => markets.map((m) => ({ chainId: m.chainId, address: MOOLAH[m.chainId]!.moolah, abi: blueAbi, functionName: 'market', args: [m.id] })), [markets])
  const reads = useChainReads('lista-markets', calls, 60_000)
  // Many fully utilized markets use the same oracle and loan asset.
  const quotes = useMemo(() => {
    const keys = new Map<string, number>()
    const calls = markets.flatMap((m) => {
      const key = `${m.chainId}:${m.params.oracle}:${m.loan}`
      if (listaPrice(m.api) != null || keys.has(key)) return []
      keys.set(key, keys.size)
      return [{ chainId: m.chainId, address: getAddress(m.params.oracle), abi: oracleAbi, functionName: 'peek', args: [m.loan] }]
    })
    return { keys, calls }
  }, [markets])
  const prices = useChainReads('lista-prices', quotes.calls, 60_000)
  const tokens = useOnchainTokensMulti(markets.flatMap((m) => [{ chainId: m.chainId, address: m.loan }, { chainId: m.chainId, address: m.collateral }]))

  const rows = useMemo<LendingRow[]>(() => markets.map((m, i) => {
    const state = reads.data[i]
    const loan = tokens.get(`${m.chainId}:${m.loan.toLowerCase()}`)
    const collateral = tokens.get(`${m.chainId}:${m.collateral.toLowerCase()}`)
    const ref = (t: typeof loan, address: Address, logo?: string | null) => (t ? { address, symbol: t.symbol ?? null, decimals: t.decimals, logo: logo ?? undefined } : undefined)
    const totals = state?.status === 'success' ? state.result as readonly [bigint, bigint, bigint, bigint, bigint, bigint] : undefined
    const utilization = totals && totals[0] > 0n ? Number(totals[2]) / Number(totals[0]) : 0
    const rates = listaRates(m.api, utilization, totals?.[5] ?? 0n)
    const base: LendingRow = {
      protocol: 'lista',
      lista: { ...m.params, zone: m.api.zone ?? m.params.zone, terms: rates.terms, rewards: m.api.rewards, borrowEmissionDetail: m.api.borrowEmissionDetail },
      chainId: m.chainId,
      key: `lista:${m.chainId}:${m.id.toLowerCase()}`,
      href: `/lend/lista/${m.chainId}/${m.id}`,
      kind: 'isolated',
      idLabel: m.id.slice(0, 10),
      loan: ref(loan, m.loan, m.api.loanIcon),
      collateral: ref(collateral, m.collateral, m.api.icon?.split(',')[0]),
      lltv: Number(m.lltv) / 1e18, lltvWad: m.lltv,
      supplyUsd: null,
      borrowUsd: null,
      liquidityUsd: null,
      borrowApy: rates.borrowApy,
      flags: [...(rates.terms ? ['Fixed term'] : []), ...(m.api.zone ? [`Zone ${m.api.zone}`] : [])],
      data: reads.pendingChains.includes(m.chainId) || tokens.pendingChains.includes(m.chainId) ? 'loading' : 'missing',
    }
    if (!totals || !loan || !collateral) return base
    const [totalSupplyAssets, , totalBorrowAssets, , , fee] = totals
    const liquidity = totalSupplyAssets > totalBorrowAssets ? totalSupplyAssets - totalBorrowAssets : 0n
    // USD per loan token from Lista's own liquidity figures (display only).
    const quote = prices.data[quotes.keys.get(`${m.chainId}:${m.params.oracle}:${m.loan}`) ?? -1]
    const usdPerToken = listaPrice(m.api, quote?.status === 'success' ? quote.result as bigint : undefined)
    const usd = (amount: bigint) => amount === 0n ? 0 : (usdPerToken == null ? null : (Number(amount) / 10 ** loan.decimals) * usdPerToken)
    return {
      ...base,
      lista: { ...base.lista!, fee: String(fee) },
      supplyAssets: totalSupplyAssets,
      borrowAssets: totalBorrowAssets,
      liquidityAssets: liquidity,
      supplyUsd: usd(totalSupplyAssets),
      borrowUsd: usd(totalBorrowAssets),
      liquidityUsd: usd(liquidity),
      utilization,
      supplyApy: rates.supplyApy,
      data: usdPerToken != null || (!totalSupplyAssets && !totalBorrowAssets) ? 'ready'
        : prices.pendingChains.includes(m.chainId) ? 'loading' : 'missing',
    }
  }), [markets, reads.data, reads.pendingChains, tokens, prices.data, prices.pendingChains, quotes])

  return {
    protocol: 'lista',
    rows,
    isLoading: waiting || listed.pending || extra.pendingChains.length > 0,
    settling: rows.some((r) => r.data === 'loading'),
    error: null,
    incomplete: wanted.filter((id) => listed.failed.includes(id) || rows.some((r) => r.chainId === id && r.data === 'missing')
      || listed.data.filter((m) => chainOfKey[m.chain] === id).length > rows.filter((r) => r.chainId === id).length && !waiting && !extra.pendingChains.includes(id))
      .map((chainId) => ({ chainId, rows: 0 })),
    retry: (ids) => {
      void params.refetch()
      ids.forEach((id) => void client.refetchQueries({ queryKey: ['lista', 'listed', id] }))
      extra.retry(ids)
      reads.retry(ids)
      prices.retry(ids)
      tokens.refetch(ids)
    },
  }
}
