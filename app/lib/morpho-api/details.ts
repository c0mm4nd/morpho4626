import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { Address, Hex } from 'viem'
import {
  fetchCuratorDetails, fetchMarketApyAverages, fetchMarketApyHistory, fetchMarketLiquidityDetail, fetchMarketStateHistory,
  fetchPendingGovernance, fetchPublicAllocatorVaults, fetchVaultApyHistory, fetchVaultStateHistory, fetchWithdrawalOptions,
  mergeMarketHistory, mergeVaultHistory, type HistoryLookback, type VaultVersion,
} from './rest'

const minute = 60_000

/**
 * State and APY history are separate queries: a failure on one side keeps the other chart, and is cached
 * as an error (retried later) rather than as an empty success.
 */
export function useMarketHistory(chainId: number, marketId: Hex, lookback: HistoryLookback) {
  const states = useQuery({
    queryKey: ['morpho-api', 'market-state-history', chainId, marketId, lookback],
    queryFn: ({ signal }) => fetchMarketStateHistory(chainId, marketId, lookback, signal),
    staleTime: 5 * minute,
    placeholderData: (previous) => previous,
  })
  const apys = useQuery({
    queryKey: ['morpho-api', 'market-apy-history', chainId, marketId, lookback],
    queryFn: ({ signal }) => fetchMarketApyHistory(chainId, marketId, lookback, signal),
    staleTime: 5 * minute,
    placeholderData: (previous) => previous,
  })
  // Placeholder (previous-range) data is only shown while *both* sides are placeholders, so a fresh state
  // series is never merged with a stale APY series from another range.
  const mixed = states.isPlaceholderData !== apys.isPlaceholderData
  const stateData = mixed && states.isPlaceholderData ? undefined : states.data
  const apyData = mixed && apys.isPlaceholderData ? undefined : apys.data
  const data = useMemo(
    () => (stateData || apyData ? mergeMarketHistory(stateData, apyData) : undefined),
    [stateData, apyData],
  )
  return { data, isFetching: states.isFetching || apys.isFetching, stateError: states.isError, apyError: apys.isError }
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
    queryFn: ({ signal }) => fetchVaultStateHistory(version!, chainId, vault, lookback, signal),
    enabled: !!version,
    staleTime: 5 * minute,
    placeholderData: (previous) => previous,
  })
  const apys = useQuery({
    queryKey: ['morpho-api', 'vault-apy-history', chainId, vault, lookback],
    queryFn: ({ signal }) => fetchVaultApyHistory(version!, chainId, vault, lookback, signal),
    enabled: !!version,
    staleTime: 5 * minute,
    placeholderData: (previous) => previous,
  })
  // Placeholder (previous-range) data is only shown while *both* sides are placeholders, so a fresh state
  // series is never merged with a stale APY series from another range.
  const mixed = states.isPlaceholderData !== apys.isPlaceholderData
  const stateData = mixed && states.isPlaceholderData ? undefined : states.data
  const apyData = mixed && apys.isPlaceholderData ? undefined : apys.data
  const data = useMemo(
    () => (stateData || apyData ? mergeVaultHistory(stateData, apyData) : undefined),
    [stateData, apyData],
  )
  return { data, isFetching: states.isFetching || apys.isFetching, stateError: states.isError, apyError: apys.isError }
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
