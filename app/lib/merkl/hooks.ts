import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { Address } from 'viem'
import { chains } from '@/lib/wagmi'
import { fetchMorphoOpportunities, fetchRewardRows, type MerklOpportunity, type MerklToken } from './api'

const minute = 60_000

export type RewardSide = 'supply' | 'borrow' | 'collateral' | 'vault'

/** One live campaign group (Merkl "opportunity") as it applies to a market side or a vault. */
export type RewardCampaign = {
  id: string
  side: RewardSide
  /** Ratio (0.044 = 4.4%). */
  apr: number
  tokens: MerklToken[]
  name: string
  /** Only some users qualify (e.g. a whitelist): not everyone earns this APR. */
  restricted: boolean
  endsAt?: number
  url?: string
}

export type Rewards = { campaigns: RewardCampaign[]; apr: number; openApr: number }

const sideOf: Record<string, RewardSide | undefined> = {
  MORPHOSUPPLY: 'supply',
  MORPHOSUPPLY_SINGLETOKEN: undefined, // "any market" campaigns are not tied to one market
  MORPHOBORROW: 'borrow',
  MORPHOCOLLATERAL: 'collateral',
  MORPHOVAULT: 'vault',
  ERC20LOGPROCESSOR: 'vault',
}

const hexPrefix = (identifier: string) => identifier.match(/^0x[0-9a-fA-F]{40}/)?.[0]?.toLowerCase()

function toCampaign(o: MerklOpportunity, side: RewardSide): RewardCampaign {
  const tokens = [...new Map((o.rewardsRecord?.breakdowns ?? []).map((b) => [b.token.address.toLowerCase(), b.token])).values()]
  return {
    id: o.id,
    side,
    apr: o.apr / 100,
    tokens,
    name: o.name,
    restricted: !/^0x[0-9a-fA-F]{40}$/.test(o.identifier) || /whitelist/i.test(o.name),
    endsAt: o.latestCampaignEnd ? Number(o.latestCampaignEnd) : undefined,
    url: o.depositUrl ?? undefined,
  }
}

const summarize = (campaigns: RewardCampaign[]): Rewards => ({
  campaigns,
  apr: campaigns.reduce((sum, c) => sum + c.apr, 0),
  openApr: campaigns.filter((c) => !c.restricted).reduce((sum, c) => sum + c.apr, 0),
})

/** Index live opportunities: markets by `chainId:first-20-bytes-of-market-id`, vaults by `chainId:address`. */
export function indexOpportunities(opportunities: MerklOpportunity[]) {
  const markets = new Map<string, RewardCampaign[]>()
  const vaults = new Map<string, RewardCampaign[]>()
  for (const o of opportunities) {
    const side = sideOf[o.type]
    const prefix = hexPrefix(o.identifier)
    if (!side || !prefix || !(o.apr > 0) || o.status !== 'LIVE') continue
    const target = side === 'vault' ? vaults : markets
    const key = `${o.chainId}:${prefix}`
    target.set(key, [...(target.get(key) ?? []), toCampaign(o, side)])
  }
  return { markets, vaults }
}

export const marketRewards = (index: ReturnType<typeof indexOpportunities>, chainId: number, marketId: string, side: Exclude<RewardSide, 'vault'>) =>
  summarize((index.markets.get(`${chainId}:${marketId.slice(0, 42).toLowerCase()}`) ?? []).filter((c) => c.side === side))

/**
 * Live Merkl incentives indexed for lookup:
 * - markets by `chainId:first-20-bytes-of-market-id` (Merkl's identifier) and side;
 * - vaults by `chainId:vault-address`.
 */
export function useMerklRewards(enabled = true) {
  const query = useQuery({
    enabled,
    queryKey: ['merkl', 'opportunities', 'morpho'],
    queryFn: ({ signal }) => fetchMorphoOpportunities(signal),
    staleTime: 10 * minute,
    retry: 1,
  })
  // A failed refresh hides cached campaigns too: the page then says rewards are unavailable, and never shows
  // an outdated APR next to that notice.
  const index = useMemo(() => indexOpportunities(query.isError ? [] : query.data?.rows ?? []), [query.data, query.isError])
  const isLoading = query.isPending && query.fetchStatus !== 'idle'
  const { error } = query
  const partial = !!query.data?.partial
  // Stable identity per data version so row memos downstream do not recompute every render.
  return useMemo(() => ({
    isLoading,
    error, partial,
    /** Rewards for a market side (supply / borrow / collateral). */
    market: (chainId: number, marketId: string, side: Exclude<RewardSide, 'vault'>) => marketRewards(index, chainId, marketId, side),
    vault: (chainId: number, vault: string) => summarize(index.vaults.get(`${chainId}:${vault.toLowerCase()}`) ?? []),
  }), [index, isLoading, error, partial])
}

// /v4/users/{address}/rewards rejects both Metis and ZKsync Era (even though /v4/chains
// lists ZKsync). A single unsupported ID returns HTTP 400 for every chain.
export const merklChainIds = chains.map((chain) => chain.id).filter((id) => id !== 1088 && id !== 324)

export function useUserRewards(user: Address | undefined) {
  return useQuery({
    queryKey: ['merkl', 'user-rewards', user],
    queryFn: ({ signal }) => fetchRewardRows(user!, merklChainIds, signal),
    enabled: !!user,
    staleTime: minute,
    retry: 1,
  })
}
