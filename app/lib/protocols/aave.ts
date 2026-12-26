import { AaveClient, chainId as aaveChainId } from '@aave/client'
import { markets as fetchMarkets } from '@aave/client/actions'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { z } from 'zod'
import { address, decimals, parseEach, uint } from './parse'
import { isFirstLoad } from '@/lib/query'
import type { LendingRow, ProtocolRows } from './types'

/** Chains where Aave v3 has markets and the console has a wallet/RPC configuration. */
export const AAVE_CHAINS = [1, 10, 56, 137, 143, 196, 8453, 42161]

let client: AaveClient | undefined
export const aaveClient = () => (client ??= AaveClient.create())

const big = (raw: string | null | undefined) => {
  try {
    return raw == null ? undefined : BigInt(raw)
  } catch {
    return undefined
  }
}
const num = (value: string | null | undefined) => {
  if (value == null) return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

/** "AaveV3EthereumLido" → "Lido"; a chain's main market → "Core". */
export function aaveVenue(name: string) {
  const rest = name.replace(/^AaveV3/, '').replace(/^(Ethereum|Base|Arbitrum|Optimism|Polygon|BNB|Bnb|Monad|XLayer|Xlayer)/, '')
  return rest || 'Core'
}

async function requestMarkets(chainId: number) {
  const result = await fetchMarkets(aaveClient(), { chainIds: [aaveChainId(chainId)] })
  if (result.isErr()) throw result.error
  return result.value
}
export type AaveMarket = Awaited<ReturnType<typeof requestMarkets>>[number]
export type AaveReserve = AaveMarket['supplyReserves'][number]

// Retain AaveKit's typed objects while validating list boundaries and token units.
const marketShape = z.object({ address, chain: z.object({ chainId: z.number() }), name: z.string(), supplyReserves: z.array(z.unknown()) })
const reserveShape = z.object({
  underlyingToken: z.object({ address, decimals, symbol: z.string() }),
  aToken: z.object({ address }),
  supplyInfo: z.object({ total: z.object({ raw: uint }), apy: z.object({ value: z.string() }) }),
  size: z.object({ usd: z.string() }),
})
const marketSchema = z.custom<AaveMarket>((m) => marketShape.safeParse(m).success)
const reserveSchema = z.custom<AaveReserve>((r) => reserveShape.safeParse(r).success)

async function loadMarkets(chainId: number) {
  const raw = await requestMarkets(chainId)
  let partial = false
  const markets = parseEach(marketSchema, raw).filter((m) => m.chain.chainId === chainId).map((market) => {
    const supplyReserves = parseEach(reserveSchema, market.supplyReserves)
    if (supplyReserves.length !== market.supplyReserves.length) partial = true
    return { ...market, supplyReserves }
  })
  return { markets, partial: partial || markets.length !== raw.length }
}

export function aaveReserveRow(market: AaveMarket, reserve: AaveReserve): LendingRow {
  const chainId = market.chain.chainId
  const token = reserve.underlyingToken
  const supply = reserve.supplyInfo
  const borrow = reserve.borrowInfo
  const flags = [
    reserve.isPaused && 'Paused',
    reserve.isFrozen && 'Frozen',
    supply.supplyCapReached && 'Supply cap reached',
    borrow?.borrowCapReached && 'Borrow cap reached',
    borrow && borrow.borrowingState !== 'ENABLED' && 'Borrowing disabled',
    reserve.isolationModeConfig && 'Isolation mode',
  ].filter(Boolean) as string[]
  return {
    protocol: 'aave',
    chainId,
    // AaveKit PercentValue.value is a ratio. DecimalValue.raw is in token base units.
    aave: reserve,
    key: `aave:${chainId}:${market.address.toLowerCase()}:${token.address.toLowerCase()}`,
    href: `/lend/aave/${chainId}/${market.address}/${token.address}`,
    kind: 'pool',
    venue: aaveVenue(market.name),
    idLabel: `${aaveVenue(market.name)} pool`,
    loan: { address: token.address, symbol: token.symbol, decimals: token.decimals, logo: token.imageUrl ?? undefined },
    maxLtv: supply.canBeCollateral ? num(supply.maxLTV.value) : undefined,
    lltv: supply.canBeCollateral ? num(supply.liquidationThreshold.value) : undefined,
    supplyAssets: big(supply.total.raw),
    borrowAssets: big(borrow?.total.amount.raw),
    liquidityAssets: big(borrow?.availableLiquidity.amount.raw),
    supplyUsd: num(reserve.size.usd) ?? null,
    borrowUsd: num(borrow?.total.usd) ?? null,
    liquidityUsd: num(borrow?.availableLiquidity.usd) ?? null,
    utilization: num(borrow?.utilizationRate.value),
    supplyApy: num(supply.apy.value),
    borrowApy: borrow ? num(borrow.apy.value) : undefined,
    flags,
    data: 'ready',
  }
}

/** Aave v3 reserves (every market on the requested chains) as unified pool rows, from the official AaveKit API. */
export function useAaveLendingRows(chainIds: number[]): ProtocolRows & { markets: AaveMarket[] | undefined } {
  const wanted = useMemo(() => chainIds.filter((id) => AAVE_CHAINS.includes(id)).sort((a, b) => a - b), [chainIds])
  const client = useQueryClient()
  const combine = useCallback((results: { data?: Awaited<ReturnType<typeof loadMarkets>>; isPending: boolean; fetchStatus: string; isError: boolean }[]) => ({
    markets: results.flatMap((r) => r.data?.markets ?? []),
    pending: results.some(isFirstLoad),
    failed: wanted.filter((_, i) => results[i]?.isError || results[i]?.data?.partial),
  }), [wanted])
  const { markets, pending, failed } = useQueries({
    queries: wanted.map((id) => aaveMarketsQuery(id)),
    combine,
  })
  const rows = useMemo(() => markets.flatMap((market) =>
    market.supplyReserves.map((reserve) => aaveReserveRow(market, reserve))), [markets])
  return {
    protocol: 'aave', rows, markets, isLoading: pending, settling: pending, error: null,
    incomplete: failed.map((chainId) => ({ chainId, rows: 0 })),
    retry: (ids) => ids.forEach((id) => void client.refetchQueries({ queryKey: ['aave', 'markets', id] })),
  }
}

export const aaveMarketsQuery = (id: number) => ({
  queryKey: ['aave', 'markets', id],
  queryFn: () => loadMarkets(id),
  staleTime: 60_000,
  retry: 1,
})
