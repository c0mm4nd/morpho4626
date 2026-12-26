import { useQuery } from '@tanstack/react-query'
import type { Address, Hex } from 'viem'
import {
  fetchCuratorDetails, fetchMarketApyAverages, fetchMarketHistory, fetchMarketLiquidityDetail, fetchPendingGovernance,
  fetchPublicAllocatorVaults, fetchVaultHistory, fetchWithdrawalOptions, type HistoryLookback, type VaultVersion,
} from './rest'

const minute = 60_000

export const useMarketHistory = (chainId: number, marketId: Hex, lookback: HistoryLookback) => useQuery({
  queryKey: ['morpho-api', 'market-history', chainId, marketId, lookback],
  queryFn: ({ signal }) => fetchMarketHistory(chainId, marketId, lookback, signal),
  staleTime: 5 * minute,
  placeholderData: (previous) => previous,
})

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

export const useVaultHistory = (version: VaultVersion | undefined, chainId: number, vault: Address, lookback: HistoryLookback) => useQuery({
  queryKey: ['morpho-api', 'vault-history', chainId, vault, lookback],
  queryFn: ({ signal }) => fetchVaultHistory(version!, chainId, vault, lookback, signal),
  enabled: !!version,
  staleTime: 5 * minute,
  placeholderData: (previous) => previous,
})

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
