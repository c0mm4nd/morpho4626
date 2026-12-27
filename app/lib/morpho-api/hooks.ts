import { isMorphoIndexed } from '@/lib/chains'
import { Market, MarketParams, type MarketId } from '@morpho-org/blue-sdk'
import { isFirstLoad } from '@/lib/query'
import { useQueries, useQueryClient, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import type { Address, Hex } from 'viem'
import {
  fetchAllListedMarkets, fetchAllListedVaultsByVersion, fetchCurators, fetchMarketsById, fetchMarketState, fetchToken, fetchTokenPrice,
  fetchUserBluePositions, fetchUserVaultPositionsByVersion, fetchVaultAllocations, fetchVaultApy, fetchVaultState,
  type ApiCurator, type ApiMarket, type ApiMarketState, type ApiToken, type ApiVault, type VaultVersion,
} from './rest'
import { chainKey, type ChainToken } from './onchain'

const minute = 60_000
const key = (address: string) => address.toLowerCase()

export function toMarketParams(market: ApiMarket) {
  return new MarketParams({
    loanToken: market.loan_token,
    collateralToken: market.collateral_token,
    oracle: market.oracle_address,
    irm: market.irm_address,
    lltv: market.lltv_wad,
  })
}

export function toMarket(market: ApiMarket, state: ApiMarketState) {
  return new Market({
    params: toMarketParams(market),
    totalSupplyAssets: state.total_supply_assets,
    totalSupplyShares: state.total_supply_shares,
    totalBorrowAssets: state.total_borrow_assets,
    totalBorrowShares: state.total_borrow_shares,
    lastUpdate: BigInt(state.last_accrual_timestamp),
    fee: state.fee_wad,
    rateAtTarget: state.rate_at_target_per_second_wad ?? undefined,
  })
}

/**
 * Listed markets for a set of chains. The Read API returns every listed market in one request, so a single
 * cached query serves any chain selection (switching networks does not refetch).
 */
export function useListedMarketsMulti(chainIds: number[]) {
  const enabled = chainIds.some(isMorphoIndexed)
  const query = useQuery({
    enabled,
    queryKey: ['morpho-api', 'markets', 'all'],
    queryFn: ({ signal }) => fetchAllListedMarkets(signal),
    staleTime: 10 * minute,
  })
  const wanted = chainIds.join()
  const data = useMemo(() => {
    const set = new Set(chainIds.filter(isMorphoIndexed))
    return query.data?.rows.filter((m) => set.has(m.chain_id))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, wanted])
  // isPending, not isLoading: a request paused while offline has no data yet and must not read as "no markets".
  if (!enabled) return { data: [], isLoading: false, error: null, partial: false, refetch: query.refetch }
  return { data, isLoading: query.isPending, error: query.error, partial: query.data?.partial, refetch: query.refetch }
}

export const useListedMarkets = (chainId: number) => useListedMarketsMulti([chainId])

export function useMarketsById(chainId: number, marketIds: Hex[]) {
  const ids = [...new Set(marketIds.map((id) => id.toLowerCase() as Hex))].sort()
  return useQuery({
    queryKey: ['morpho-api', 'markets-by-id', chainId, ids],
    queryFn: async ({ signal }) => {
      const chunks = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, i * 100 + 100))
      return (await Promise.all(chunks.map((chunk) => fetchMarketsById(chainId, chunk, signal)))).flat()
    },
    enabled: ids.length > 0,
    staleTime: 10 * minute,
  })
}

/** Builds blue-sdk `Market` instances from API state so APY/utilization use the SDK's own math. */
export function useMarketStates(chainId: number, markets: ApiMarket[] | undefined) {
  const combine = useCallback((results: UseQueryResult<ApiMarketState>[]) => {
    const byId = new Map<MarketId, Market>()
    results.forEach((result, index) => {
      const market = markets?.[index]
      if (market && result.data) byId.set(market.market_id as MarketId, toMarket(market, result.data))
    })
    return { byId, loaded: results.filter((r) => r.isSuccess).length, total: results.length }
  }, [markets])
  return useQueries({
    queries: (markets ?? []).map((market) => ({
      queryKey: ['morpho-api', 'market-state', chainId, market.market_id],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchMarketState(chainId, market.market_id, signal),
      staleTime: minute,
    })),
    combine,
  })
}

const uniqueAddresses = (addresses: (Address | undefined)[]) =>
  [...new Set(addresses.filter((a): a is Address => !!a).map(key))].sort() as Address[]

function combineByAddress<T>(addresses: Address[]) {
  return (results: UseQueryResult<T>[]) => {
    const byAddress = new Map<string, T>()
    results.forEach((result, index) => result.data != null && byAddress.set(addresses[index]!, result.data))
    return byAddress
  }
}

export function useTokens(chainId: number, addresses: (Address | undefined)[]) {
  const unique = uniqueAddresses(addresses)
  const combine = useCallback(combineByAddress<ApiToken>(unique), [unique.join()])
  return useQueries({
    queries: unique.map((address) => ({
      queryKey: ['morpho-api', 'token', chainId, address],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchToken(chainId, address, signal),
      staleTime: Infinity,
      retry: 1,
    })),
    combine,
  })
}

export function useTokenPrices(chainId: number, addresses: (Address | undefined)[]) {
  const unique = uniqueAddresses(addresses)
  const combine = useCallback(combineByAddress<number | null>(unique), [unique.join()])
  return useQueries({
    queries: unique.map((address) => ({
      queryKey: ['morpho-api', 'price', chainId, address],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchTokenPrice(chainId, address, signal),
      staleTime: 5 * minute,
      retry: 1,
    })),
    combine,
  }) as Map<string, number>
}

/** USD prices for tokens on any chains, keyed by `chainId:address`. */
export function useTokenPricesMulti(tokens: (ChainToken | undefined)[]) {
  const unique = [...new Map(tokens.filter((t): t is ChainToken => !!t?.address).map((t) => [chainKey(t.chainId, t.address), t])).values()]
    .sort((a, b) => chainKey(a.chainId, a.address).localeCompare(chainKey(b.chainId, b.address)))
  const keys = unique.map((t) => chainKey(t.chainId, t.address))
  const combine = useCallback((results: UseQueryResult<number | null>[]) => Object.assign(combineByAddress<number | null>(keys as Address[])(results), {
    /** Keys whose price request has not finished yet. */
    pending: new Set(keys.filter((_, i) => results[i]?.isPending)),
    /** Keys whose price request failed (a 404 is not a failure: that token simply has no price). */
    failed: new Set(keys.filter((_, i) => results[i]?.isError)),
  }), [keys.join()])
  const client = useQueryClient()
  const result = useQueries({
    queries: unique.map(({ chainId, address }) => ({
      queryKey: ['morpho-api', 'price', chainId, key(address)],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchTokenPrice(chainId, address, signal),
      staleTime: 5 * minute,
      retry: 1,
    })),
    combine,
  })
  const retry = useCallback(() => void client.refetchQueries({ queryKey: ['morpho-api', 'price'], type: 'active', predicate: (q) => q.state.status === 'error' }), [client])
  return useMemo(() => Object.assign(result, { retry }), [result, retry]) as Map<string, number> & { pending: Set<string>; failed: Set<string>; retry: () => void }
}

export const lookup = <T,>(map: Map<string, T>, address: string | undefined) => (address ? map.get(key(address)) : undefined)
export const lookupOn = <T,>(map: Map<string, T>, chainId: number, address: string | undefined) => (address ? map.get(chainKey(chainId, address)) : undefined)

/**
 * V1 and V2 listings as independent queries. `partialError` names a version whose listing failed while the
 * other loaded, so callers can say the list is incomplete instead of silently dropping vaults.
 */
export function useListedVaultsMulti(chainIds: number[]) {
  const enabled = chainIds.some(isMorphoIndexed)
  // One request per version covers every chain; filter to the selection client-side.
  const v1 = useQuery({
    enabled,
    queryKey: ['morpho-api', 'vaults', 'all', 'v1'],
    queryFn: ({ signal }) => fetchAllListedVaultsByVersion('v1', signal),
    staleTime: 10 * minute,
  })
  const v2 = useQuery({
    enabled,
    queryKey: ['morpho-api', 'vaults', 'all', 'v2'],
    queryFn: ({ signal }) => fetchAllListedVaultsByVersion('v2', signal),
    staleTime: 10 * minute,
  })
  const wanted = chainIds.join()
  const data = useMemo(() => {
    if (!v1.data && !v2.data) return undefined
    const set = new Set(chainIds.filter(isMorphoIndexed))
    return [...(v1.data?.rows ?? []), ...(v2.data?.rows ?? [])].filter((v) => set.has(v.chainId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v1.data, v2.data, wanted])
  if (!enabled) return { data: [], isLoading: false, waiting: [], isPending: false, isError: false, error: null, partialError: null, refetch: () => {}, failed: [] }
  const failed = [(v1.isError || v1.data?.partial) && 'V1', (v2.isError || v2.data?.partial) && 'V2'].filter(Boolean) as string[]
  /** One version is in while the other is still pending (slow or paused offline): the list is not complete yet. */
  const waiting = data ? ([v1.isPending && 'V1', v2.isPending && 'V2'].filter(Boolean) as string[]) : []
  return {
    data,
    // Nothing to show until a version lands (isPending covers requests paused offline).
    isLoading: !data && (v1.isPending || v2.isPending),
    waiting,
    /** Still resolving (first load or retries) — a vault missing from `data` may yet appear. */
    isPending: v1.isPending || v2.isPending,
    isError: v1.isError && v2.isError,
    error: v1.isError && v2.isError ? v1.error : null,
    partialError: failed.length ? `Morpho ${failed.join(' and ')} vault listing is incomplete.` : null,
    refetch: () => {
      if (failed.includes('V1')) void v1.refetch()
      if (failed.includes('V2')) void v2.refetch()
    },
    failed,
  }
}

export const useListedVaults = (chainId: number) => useListedVaultsMulti([chainId])

/** 24h APY per vault (any chains), keyed by `chainId:address`. */
export function useVaultApys(vaults: Pick<ApiVault, 'address' | 'version' | 'chainId'>[] | undefined) {
  const list = vaults ?? []
  const combine = useCallback((results: UseQueryResult<number | null>[]) => {
    const byKey = new Map<string, number | null>()
    const failed = new Set<string>()
    results.forEach((result, index) => {
      const k = chainKey(list[index]!.chainId, list[index]!.address)
      if (result.isSuccess) byKey.set(k, result.data)
      else if (result.isError) failed.add(k)
    })
    return { byKey, failed, loaded: results.filter((r) => !r.isPending).length }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaults])
  const client = useQueryClient()
  const result = useQueries({
    queries: list.map((vault) => ({
      queryKey: ['morpho-api', 'vault-apy', vault.chainId, vault.address],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchVaultApy(vault.version, vault.chainId, vault.address, 'one_day', signal),
      staleTime: 5 * minute,
      retry: 1,
    })),
    combine,
  })
  const retry = useCallback(() => void client.refetchQueries({ queryKey: ['morpho-api', 'vault-apy'], type: 'active', predicate: (q) => q.state.status === 'error' }), [client])
  return { ...result, retry }
}

export function useVaultAllocations(version: VaultVersion | undefined, chainId: number, vault: Address | undefined) {
  return useQuery({
    queryKey: ['morpho-api', 'vault-allocations', chainId, vault],
    queryFn: ({ signal }) => fetchVaultAllocations(version!, chainId, vault!, signal),
    enabled: !!vault && !!version,
    staleTime: minute,
  })
}

export function useCurators(enabled = true) {
  const query = useQuery({
    enabled,
    queryKey: ['morpho-api', 'curators'],
    queryFn: ({ signal }) => fetchCurators(signal),
    staleTime: 60 * minute,
  })
  return useMemo(() => {
    const byAddress = new Map<string, ApiCurator>()
    query.data?.rows.forEach((curator) => curator.addresses.forEach(({ chain_id, curator_address }) =>
      byAddress.set(`${chain_id}:${key(curator_address)}`, curator)))
    return Object.assign(byAddress, { partial: query.isError || !!query.data?.partial, refetch: query.refetch })
  }, [query.data, query.isError, query.refetch])
}

export function useUserPositions(user: Address | undefined, scope?: number[], kind?: 'markets' | 'deposits') {
  const enabled = !scope || scope.some(isMorphoIndexed)
  const blue = useQuery({
    queryKey: ['morpho-api', 'user-blue', user],
    queryFn: ({ signal }) => fetchUserBluePositions(user!, signal),
    enabled: !!user && enabled && kind !== 'deposits',
    staleTime: minute,
  })
  // V1 and V2 separately: one version's outage must not discard the other's positions.
  const v1 = useQuery({
    queryKey: ['morpho-api', 'user-vaults', 'v1', user],
    queryFn: ({ signal }) => fetchUserVaultPositionsByVersion('v1', user!, signal),
    enabled: !!user && enabled && kind !== 'markets',
    staleTime: minute,
  })
  const v2 = useQuery({
    queryKey: ['morpho-api', 'user-vaults', 'v2', user],
    queryFn: ({ signal }) => fetchUserVaultPositionsByVersion('v2', user!, signal),
    enabled: !!user && enabled && kind !== 'markets',
    staleTime: minute,
  })
  const settled = !v1.isPending && !v2.isPending
  const data = useMemo(
    () => (settled && (v1.data || v2.data) ? [...(v1.data?.rows ?? []), ...(v2.data?.rows ?? [])] : undefined),
    [settled, v1.data, v2.data],
  )
  const failedVersions = [(v1.isError || v1.data?.partial) && 'v1', (v2.isError || v2.data?.partial) && 'v2'].filter(Boolean) as VaultVersion[]
  const { refetch: refetchV1 } = v1
  const { refetch: refetchV2 } = v2
  const refetch = useCallback(() => Promise.all([refetchV1(), refetchV2()]), [refetchV1, refetchV2])
  const vaults = {
    /** Positions from every version that loaded; see `failedVersions` for what is missing. */
    data,
    isPending: enabled && (v1.isPending || v2.isPending),
    isLoading: isFirstLoad(v1) || isFirstLoad(v2),
    /** At least one version failed: `data` may be incomplete. */
    isError: enabled && failedVersions.length > 0,
    error: v1.error ?? v2.error,
    failedVersions,
    dataUpdatedAt: Math.max(v1.dataUpdatedAt, v2.dataUpdatedAt),
    /** A version's request is paused waiting for the network. */
    paused: v1.fetchStatus === 'paused' || v2.fetchStatus === 'paused',
    refetch,
  }
  return { blue: { ...blue, isPending: enabled && blue.isPending, data: blue.data?.rows, isError: enabled && (blue.isError || !!blue.data?.partial) }, vaults }
}
