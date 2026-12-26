import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { Address, Hex } from 'viem'
import {
  fetchCuratorDetails, fetchMarketApyAverages, fetchMarketApyHistory, fetchMarketLiquidityDetail, fetchMarketStateHistory,
  fetchPendingGovernance, fetchPublicAllocatorVaults, fetchVaultApyHistory, fetchVaultStateHistory, fetchWithdrawalOptions,
  mergeMarketHistory, mergeVaultHistory, type HistoryLookback, type VaultVersion,
} from './rest'

const minute = 60_000

type Ranged<T> = { lookback: HistoryLookback; rows: T[] }

/**
 * Merges state and APY history only when both payloads belong to the same range. Placeholder data keeps
 * the previous range on screen while a new one loads, but two placeholders can come from different ranges
 * after quick switches; prefer the side matching the requested range, else keep a single consistent side.
 */
export function mergeSameRange<S, A, P>(states: Ranged<S> | undefined, apys: Ranged<A> | undefined, lookback: HistoryLookback, merge: (s?: S[], a?: A[]) => P[]) {
  if (!states && !apys) return undefined
  if (states && apys && states.lookback === apys.lookback) return merge(states.rows, apys.rows)
  if (states && (!apys || states.lookback === lookback)) return merge(states.rows, undefined)
  if (apys && (!states || apys.lookback === lookback)) return merge(undefined, apys.rows)
  return merge(states!.rows, undefined)
}

/**
 * State and APY history are separate queries: a failure on one side keeps the other chart, and is cached
 * as an error (retried later) rather than as an empty success.
 */
export function useMarketHistory(chainId: number, marketId: Hex, lookback: HistoryLookback) {
  const states = useQuery({
    queryKey: ['morpho-api', 'market-state-history', chainId, marketId, lookback],
    queryFn: async ({ signal }) => ({ lookback, rows: await fetchMarketStateHistory(chainId, marketId, lookback, signal) }),
    staleTime: 5 * minute,
    placeholderData: (previous) => previous,
  })
  const apys = useQuery({
    queryKey: ['morpho-api', 'market-apy-history', chainId, marketId, lookback],
    queryFn: async ({ signal }) => ({ lookback, rows: await fetchMarketApyHistory(chainId, marketId, lookback, signal) }),
    staleTime: 5 * minute,
    placeholderData: (previous) => previous,
  })
  const data = useMemo(
    () => mergeSameRange(states.data, apys.data, lookback, mergeMarketHistory),
    [states.data, apys.data, lookback],
  )
  return {
    data,
    isFetching: states.isFetching || apys.isFetching,
    stateError: states.isError,
    apyError: apys.isError,
    retry: () => {
      if (states.isError) void states.refetch()
      if (apys.isError) void apys.refetch()
    },
  }
}

export const useMarketApyAverages = (chainId: number, marketId: Hex) => useQuery({
  queryKey: ['morpho-api', 'market-apy-averages', chainId, marketId],
  queryFn: ({ signal }) => fetchMarketApyAverages(chainId, marketId, signal),
  staleTime: 5 * minute,
})

export const useMarketLiquidityDetail = (chainId: number, marketId: Hex) => useQuery({
  queryKey: ['morpho-api', 'market-liquidity', chainId, marketId],
  queryFn: ({ signal }) => fetchMarketLiquidityDetail(chainId, marketId, signal),
  staleTime: minute,
})

export const usePublicAllocatorVaults = (chainId: number, marketId: Hex) => useQuery({
  queryKey: ['morpho-api', 'pa-vaults', chainId, marketId],
  queryFn: ({ signal }) => fetchPublicAllocatorVaults(chainId, marketId, signal),
  staleTime: 5 * minute,
})

export function useVaultHistory(version: VaultVersion | undefined, chainId: number, vault: Address, lookback: HistoryLookback) {
  const states = useQuery({
    queryKey: ['morpho-api', 'vault-state-history', chainId, vault, lookback],
    queryFn: async ({ signal }) => ({ lookback, rows: await fetchVaultStateHistory(version!, chainId, vault, lookback, signal) }),
    enabled: !!version,
    staleTime: 5 * minute,
    placeholderData: (previous) => previous,
  })
  const apys = useQuery({
    queryKey: ['morpho-api', 'vault-apy-history', chainId, vault, lookback],
    queryFn: async ({ signal }) => ({ lookback, rows: await fetchVaultApyHistory(version!, chainId, vault, lookback, signal) }),
    enabled: !!version,
    staleTime: 5 * minute,
    placeholderData: (previous) => previous,
  })
  const data = useMemo(
    () => mergeSameRange(states.data, apys.data, lookback, mergeVaultHistory),
    [states.data, apys.data, lookback],
  )
  return {
    data,
    isFetching: states.isFetching || apys.isFetching,
    stateError: states.isError,
    apyError: apys.isError,
    retry: () => {
      if (states.isError) void states.refetch()
      if (apys.isError) void apys.refetch()
    },
  }
}

export const usePendingGovernance = (version: VaultVersion | undefined, chainId: number, vault: Address) => useQuery({
  queryKey: ['morpho-api', 'vault-governance', chainId, vault],
  queryFn: ({ signal }) => fetchPendingGovernance(version!, chainId, vault, signal),
  enabled: !!version,
  staleTime: 5 * minute,
})

export const useWithdrawalOptions = (version: VaultVersion | undefined, chainId: number, vault: Address) => useQuery({
  queryKey: ['morpho-api', 'vault-withdrawal-options', chainId, vault],
  queryFn: ({ signal }) => fetchWithdrawalOptions(chainId, vault, signal),
  enabled: version === 'v2',
  staleTime: minute,
})

export const useCuratorDetails = (chainId: number, curator: Address | null | undefined) => useQuery({
  queryKey: ['morpho-api', 'curator-details', chainId, curator],
  queryFn: ({ signal }) => fetchCuratorDetails(chainId, curator!, signal),
  enabled: !!curator,
  staleTime: 60 * minute,
  retry: false,
})
