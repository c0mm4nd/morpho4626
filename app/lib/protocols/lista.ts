import { blueAbi } from '@morpho-org/blue-sdk-viem'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { getAddress, type Address, type Hex } from 'viem'
import { z } from 'zod'
import { useChainReads, useOnchainTokensMulti } from '@/lib/morpho-api/onchain'
import { isFirstLoad } from '@/lib/query'
import { parseEach } from './parse'
import type { LendingRow, ProtocolRows } from './types'

/** Lista Lending (Moolah, a Morpho Blue fork). Addresses from Lista's official Smart Contract tables. */
export const MOOLAH: Record<number, { moolah: Address; key: string }> = {
  56: { moolah: '0x8F73b65B4caAf64FBA2aF91cC5D4a2A1318E5D8C', key: 'bsc' },
  1: { moolah: '0xf820fB4680712CD7263a0D3D024D5b5aEA82Fd70', key: 'ethereum' },
  4663: { moolah: '0xE4153Eb04417bE05b8d6B2222E4Cdd8AE674ee76', key: 'robinhood' },
}
const chainOfKey = Object.fromEntries(Object.entries(MOOLAH).map(([id, d]) => [d.key, Number(id)]))

export const LISTA_API = 'https://api.lista.org'
const num = z.union([z.string(), z.number()]).transform(Number)

/** Immutable market params (and API totals, display only), every chain in one call. */
const allMarketsSchema = z.object({
  data: z.array(z.unknown()),
})
const marketParamsSchema = z.object({
    id: z.string(),
    loanToken: z.string(),
    collateralToken: z.string(),
    oracle: z.string(),
    irm: z.string(),
    lltv: z.string(),
    fee: z.string().optional(),
    chain: z.string(),
    zone: z.number().optional(),
})
/** Listed markets with Lista's display figures (APY, USD liquidity). */
const listSchema = z.object({
  data: z.object({
    total: z.number(),
    list: z.array(z.unknown()),
  }),
})
const listItemSchema = z.object({
  id: z.string(),
  liquidity: num,
  liquidityUsd: num,
  utilization: num,
  rate: num.optional(),
  supplyApy: num.optional(),
  chain: z.string(),
  zone: z.number().optional(),
  termType: z.union([z.string(), z.number()]).nullable().optional(),
})

async function getJson<T extends z.ZodType>(path: string, schema: T, signal?: AbortSignal): Promise<z.infer<T>> {
  const response = await fetch(`${LISTA_API}${path}`, { signal, headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Lista API ${response.status} on ${path.split('?')[0]}`)
  return schema.parse(await response.json())
}

async function fetchListed(chainKey: string, signal?: AbortSignal) {
  const all: z.infer<typeof listItemSchema>[] = []
  let received = 0
  // The API caps pageSize (50 today) whatever is requested: stop on the raw count, not on page arithmetic.
  for (let page = 1; page <= 50; page++) {
    const { data } = await getJson(`/api/moolah/borrow/markets?chain=${chainKey}&page=${page}&pageSize=100`, listSchema, signal)
    received += data.list.length
    all.push(...parseEach(listItemSchema, data.list))
    if (received >= data.total || data.list.length === 0) break
  }
  return all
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
  const listed = useQuery({
    queryKey: ['lista', 'listed', wanted],
    queryFn: async ({ signal }) => (await Promise.all(wanted.map((id) => fetchListed(MOOLAH[id]!.key, signal)))).flat(),
    enabled: wanted.length > 0,
    staleTime: 60_000,
    retry: 1,
  })

  // Listed markets with their immutable params; live totals are read from the Moolah contract itself.
  const markets = useMemo(() => {
    const byId = new Map(parseEach(marketParamsSchema, params.data?.data ?? []).map((m) => [`${m.chain}:${m.id.toLowerCase()}`, m]))
    return (listed.data ?? []).flatMap((item) => {
      const chainId = chainOfKey[item.chain]
      const p = byId.get(`${item.chain}:${item.id.toLowerCase()}`)
      if (chainId == null || !p || !wanted.includes(chainId)) return []
      return [{ chainId, id: p.id as Hex, loan: getAddress(p.loanToken), collateral: getAddress(p.collateralToken), lltv: BigInt(p.lltv), fee: p.fee ? Number(p.fee) / 1e18 : 0, api: item }]
    })
  }, [params.data, listed.data, wanted])

  const calls = useMemo(() => markets.map((m) => ({ chainId: m.chainId, address: MOOLAH[m.chainId]!.moolah, abi: blueAbi, functionName: 'market', args: [m.id] })), [markets])
  const reads = useChainReads('lista-markets', calls, 60_000)
  const tokens = useOnchainTokensMulti(markets.flatMap((m) => [{ chainId: m.chainId, address: m.loan }, { chainId: m.chainId, address: m.collateral }]))

  const rows = useMemo<LendingRow[]>(() => markets.map((m, i) => {
    const state = reads.data[i]
    const loan = tokens.get(`${m.chainId}:${m.loan.toLowerCase()}`)
    const collateral = tokens.get(`${m.chainId}:${m.collateral.toLowerCase()}`)
    const ref = (t: typeof loan, address: Address) => (t ? { address, symbol: t.symbol ?? null, decimals: t.decimals, logo: t.logo_uri ?? undefined } : undefined)
    const base: LendingRow = {
      protocol: 'lista',
      chainId: m.chainId,
      key: `lista:${m.chainId}:${m.id.toLowerCase()}`,
      href: `/lend/lista/${m.chainId}/${m.id}`,
      kind: 'isolated',
      idLabel: m.id.slice(0, 10),
      loan: ref(loan, m.loan),
      collateral: ref(collateral, m.collateral),
      lltv: Number(m.lltv) / 1e18,
      supplyUsd: null,
      borrowUsd: null,
      liquidityUsd: null,
      // Lista's `rate` is the borrow APY as a ratio; its `supplyApy` is 0 (lenders supply through vaults), so the
      // market-level supply rate is derived: borrow APY × utilization × (1 − fee).
      borrowApy: m.api.rate,
      flags: m.api.zone ? [`Zone ${m.api.zone}`] : undefined,
      data: reads.pendingChains.includes(m.chainId) ? 'loading' : 'missing',
    }
    if (state?.status !== 'success' || !loan || !collateral) return base
    const [totalSupplyAssets, , totalBorrowAssets] = state.result as readonly bigint[]
    const liquidity = totalSupplyAssets! > totalBorrowAssets! ? totalSupplyAssets! - totalBorrowAssets! : 0n
    const utilization = totalSupplyAssets! > 0n ? Number((totalBorrowAssets! * 1_000_000n) / totalSupplyAssets!) / 1_000_000 : 0
    // USD per loan token from Lista's own liquidity figures (display only).
    const usdPerToken = m.api.liquidity > 0 ? m.api.liquidityUsd / m.api.liquidity : null
    const usd = (amount: bigint) => (usdPerToken == null ? null : (Number(amount) / 10 ** loan.decimals) * usdPerToken)
    return {
      ...base,
      supplyAssets: totalSupplyAssets,
      borrowAssets: totalBorrowAssets,
      liquidityAssets: liquidity,
      supplyUsd: usd(totalSupplyAssets!),
      borrowUsd: usd(totalBorrowAssets!),
      liquidityUsd: usd(liquidity),
      utilization,
      supplyApy: m.api.rate == null ? undefined : m.api.rate * utilization * (1 - m.fee),
      data: 'ready',
    }
  }), [markets, reads.data, reads.pendingChains, tokens])

  return {
    protocol: 'lista',
    rows,
    isLoading: isFirstLoad(params) || isFirstLoad(listed),
    settling: rows.some((r) => r.data === 'loading'),
    error: params.error ?? listed.error,
    incomplete: [],
    retry: (ids) => {
      void params.refetch()
      void listed.refetch()
      reads.retry(ids)
      tokens.refetch(ids)
    },
  }
}
