import { AaveClient, chainId as aaveChainId } from '@aave/client'
import { markets as fetchMarkets } from '@aave/client/actions'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { z } from 'zod'
import { address, decimals, numeric, parseEach, uint } from './parse'
import { isFirstLoad } from '@/lib/query'
import type { LendingRow, ProtocolRows } from './types'

/** Chains where Aave v3 has markets and the console has a wallet/RPC configuration. */
export const AAVE_CHAINS = [1, 10, 56, 100, 137, 143, 146, 196, 324, 1088, 1868, 4326, 5000, 8453, 9745, 42161, 42220, 43114, 57073, 59144, 534352]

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
  const rest = name.startsWith('AaveV3Ethereum') ? name.slice('AaveV3Ethereum'.length) : ''
  return rest || 'Core'
}

async function requestMarkets(ids: number[]) {
  const result = await fetchMarkets(aaveClient(), { chainIds: ids.map((id) => aaveChainId(id)) })
  if (result.isErr()) throw result.error
  return result.value
}
export type AaveMarket = Awaited<ReturnType<typeof requestMarkets>>[number]
export type AaveReserve = AaveMarket['supplyReserves'][number]

// Validate every field used by both list projections and the reserve detail before retaining AaveKit types.
const marketShape = z.object({ address, chain: z.object({ chainId: z.number() }), name: z.string(), supplyReserves: z.array(z.unknown()) })
const ratio = z.object({ value: numeric })
const limit = z.object({ value: z.string().regex(/^(?:0(?:\.\d{1,4})?|1(?:\.0+)?)$/) })
const amount = z.object({ raw: uint, decimals })
const cap = z.object({ amount })
const balance = z.object({ amount, usd: numeric })
const reserveShape = z.object({
  underlyingToken: z.object({ address, decimals, symbol: z.string(), imageUrl: z.string().nullish() }),
  aToken: z.object({ address, name: z.string(), symbol: z.string() }),
  isPaused: z.boolean(), isFrozen: z.boolean(), usdOracleAddress: address, interestRateStrategyAddress: address,
  supplyInfo: z.object({
    total: amount, apy: ratio, maxLTV: limit, liquidationThreshold: limit, liquidationBonus: ratio,
    canBeCollateral: z.boolean(), supplyCapReached: z.boolean(), supplyCap: cap,
  }),
  borrowInfo: z.object({
    total: balance, availableLiquidity: balance, borrowCap: cap, borrowCapReached: z.boolean(),
    borrowingState: z.string(), apy: ratio, utilizationRate: ratio, reserveFactor: ratio, baseVariableBorrowRate: ratio,
    optimalUsageRate: ratio, variableRateSlope1: ratio, variableRateSlope2: ratio,
  }).nullable(),
  eModeInfo: z.array(z.object({
    categoryId: z.number(), label: z.string(), canBeCollateral: z.boolean(), canBeBorrowed: z.boolean(),
    maxLTV: limit, liquidationThreshold: limit,
  })),
  isolationModeConfig: z.object({
    canBeCollateral: z.boolean(), canBeBorrowed: z.boolean(), debtCeiling: z.object({ usd: numeric }),
  }).nullable(),
  incentives: z.array(z.object({ __typename: z.string(), name: z.string().nullish(), multiplier: numeric.nullish() })),
  size: z.object({ usd: numeric }),
})
const marketSchema = z.custom<AaveMarket>((m) => marketShape.safeParse(m).success)
const reserveSchema = z.custom<AaveReserve>((r) => reserveShape.safeParse(r).success)

// Coalesce same-turn React Query misses (including Dashboard) without coupling their cache or retries.
// Keep Ethereum's large response separate. A failed batch falls back to per-chain reads.
type Pending = { id: number; resolve: (markets: readonly AaveMarket[]) => void; reject: (error: unknown) => void }
let pending: Pending[] = []
async function flush(batch: Pending[]) {
  try {
    const markets = await requestMarkets(batch.map(({ id }) => id))
    for (const { id, resolve, reject } of batch) {
      const rows = markets.filter((m) => m?.chain?.chainId === id)
      if (rows.length) resolve(rows)
      else reject(new Error(`Missing Aave markets for chain ${id}`))
    }
  } catch (error) {
    if (batch.length === 1) batch[0]!.reject(error)
    else for (const entry of batch) void flush([entry])
  }
}

async function loadMarkets(id: number) {
  const markets = await new Promise<readonly AaveMarket[]>((resolve, reject) => {
    if (id === 1) return void flush([{ id, resolve, reject }])
    pending.push({ id, resolve, reject })
    if (pending.length === 1) queueMicrotask(() => {
      const batch = pending
      pending = []
      for (let i = 0; i < batch.length; i += 5) void flush(batch.slice(i, i + 5))
    })
  })
  return parseAaveMarkets(id, markets)
}

export function parseAaveMarkets(chainId: number, raw: readonly unknown[]) {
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
    reserve.isolationModeConfig?.canBeCollateral && 'Isolated collateral',
    reserve.isolationModeConfig?.canBeBorrowed && 'Borrowable in isolation',
  ].filter(Boolean) as string[]
  return {
    protocol: 'aave',
    chainId,
    // AaveKit PercentValue.value is a ratio. DecimalValue.raw is in token base units.
    aave: reserve,
    pool: market.address,
    key: `aave:${chainId}:${market.address.toLowerCase()}:${token.address.toLowerCase()}`,
    href: `/lend/aave/${chainId}/${market.address}/${token.address}`,
    kind: 'pool',
    venue: aaveVenue(market.name),
    idLabel: `${aaveVenue(market.name)} pool`,
    loan: { address: token.address, symbol: token.symbol, decimals: token.decimals, logo: token.imageUrl ?? undefined },
    maxLtv: num(supply.maxLTV.value),
    lltv: num(supply.liquidationThreshold.value),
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
