import { AaveClient, chainId as aaveChainId } from '@aave/client'
import { markets as fetchMarkets } from '@aave/client/actions'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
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

async function loadMarkets(chainIds: number[]) {
  const result = await fetchMarkets(aaveClient(), { chainIds: chainIds.map((id) => aaveChainId(id)) })
  if (result.isErr()) throw result.error
  return result.value
}
export type AaveMarket = Awaited<ReturnType<typeof loadMarkets>>[number]
export type AaveReserve = AaveMarket['supplyReserves'][number]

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
  const query = useQuery({
    queryKey: ['aave', 'markets', wanted],
    queryFn: () => loadMarkets(wanted),
    enabled: wanted.length > 0,
    staleTime: 60_000,
    retry: 1,
  })
  const rows = useMemo(
    () => (query.data ?? []).flatMap((market) => market.supplyReserves.map((reserve) => aaveReserveRow(market, reserve))),
    [query.data],
  )
  return {
    protocol: 'aave',
    rows,
    markets: query.data,
    isLoading: isFirstLoad(query),
    settling: false,
    error: query.error,
    incomplete: [],
    retry: () => void query.refetch(),
  }
}
