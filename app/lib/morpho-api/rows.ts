import { isMorphoIndexed } from '@/lib/chains'
import type { Market } from '@morpho-org/blue-sdk'
import { borrowApyOf, supplyApyOf } from '@/lib/blue/accrual'
import { useCallback, useMemo, useRef } from 'react'
import { zeroAddress, type Address, type Hex } from 'viem'
import { toUsd } from '@/lib/format'
import { useMerklRewards, type Rewards } from '@/lib/merkl/hooks'
import { lookupOn, useCurators, useListedMarketsMulti, useListedVaultsMulti, useTokenPricesMulti, useVaultApys } from './hooks'
import { chainKey, useOnchainMarketsMulti, useOnchainTokensMulti, useOnchainVaultAssetsMulti, type TokenMeta } from './onchain'
import type { ApiCurator, ApiMarket, ApiVault } from './rest'

export type MarketRow = {
  id: Hex
  chainId: number
  api: ApiMarket
  market?: Market
  loan?: TokenMeta
  collateral?: TokenMeta
  loanPrice?: number
  collateralPrice?: number
  lltv: bigint
  supplyUsd: number | null
  borrowUsd: number | null
  liquidityUsd: number | null
  utilization?: bigint
  supplyApy?: number
  borrowApy?: number
  /** Merkl incentives for suppliers, and for borrowers (borrow + collateral campaigns). */
  supplyRewards?: Rewards
  borrowRewards?: Rewards
  /** loading: on-chain state, tokens or price still arriving; missing: settled without state, token metadata or a price that failed to load. */
  data: RowData
}

export type RowData = 'loading' | 'ready' | 'missing'

/** Per-chain count of rows whose on-chain data is missing after the reads settled. */
export type Incomplete = { chainId: number; rows: number }[]

function incompleteByChain(rows: { chainId: number; data: RowData }[]): Incomplete {
  const counts = new Map<number, number>()
  for (const row of rows) if (row.data === 'missing') counts.set(row.chainId, (counts.get(row.chainId) ?? 0) + 1)
  return [...counts.entries()].map(([chainId, n]) => ({ chainId, rows: n }))
}

export function buildMarketRows(
  markets: ApiMarket[],
  states: Map<string, Market>,
  tokens: Map<string, TokenMeta>,
  prices: Map<string, number>,
  loading: (api: ApiMarket) => boolean = () => false,
  priceFailed: (api: ApiMarket) => boolean = () => false,
  rateMissing: Set<string> = new Set(),
): MarketRow[] {
  return markets.map((api) => {
    const chainId = api.chain_id
    const market = states.get(chainKey(chainId, api.market_id))
    const loan = lookupOn(tokens, chainId, api.loan_token)
    const loanPrice = lookupOn(prices, chainId, api.loan_token)
    const rateKnown = !rateMissing.has(chainKey(chainId, api.market_id))
    return {
      data: loading(api) ? 'loading' : market && rateKnown && loan && lookupOn(tokens, chainId, api.collateral_token) && !priceFailed(api) ? 'ready' : 'missing',
      id: api.market_id,
      chainId,
      api,
      market,
      loan,
      collateral: lookupOn(tokens, chainId, api.collateral_token),
      loanPrice,
      collateralPrice: lookupOn(prices, chainId, api.collateral_token),
      lltv: api.lltv_wad,
      supplyUsd: toUsd(market?.totalSupplyAssets, loan?.decimals, loanPrice),
      borrowUsd: toUsd(market?.totalBorrowAssets, loan?.decimals, loanPrice),
      liquidityUsd: toUsd(market?.liquidity, loan?.decimals, loanPrice),
      utilization: market?.utilization,
      supplyApy: rateKnown && market ? supplyApyOf(market) : undefined,
      borrowApy: rateKnown && market ? borrowApyOf(market) : undefined,
    }
  })
}

const asChains = (chains: number | number[]) => (Array.isArray(chains) ? chains : [chains])

/** Listed, non-idle Blue markets on one or more chains with live state, token metadata and USD prices. */
export function useMarketRows(chains: number | number[]) {
  const chainIds = asChains(chains)
  const listed = useListedMarketsMulti(chainIds)
  const markets = useMemo(
    () => listed.data?.filter((market) => market.collateral_token !== zeroAddress && market.lltv_wad > 0n),
    [listed.data],
  )
  const states = useOnchainMarketsMulti(markets)
  const tokens = useOnchainTokensMulti(markets?.flatMap((m) => [{ chainId: m.chain_id, address: m.loan_token }, { chainId: m.chain_id, address: m.collateral_token }]) ?? [])
  // Only loan-token prices are needed for list sizing; collateral prices are fetched on detail pages.
  const prices = useTokenPricesMulti(markets?.map((m) => ({ chainId: m.chain_id, address: m.loan_token })) ?? [])
  const merkl = useMerklRewards(chainIds.some(isMorphoIndexed))
  const rows = useMemo(() => {
    const pending = new Set([...states.pendingChains, ...tokens.pendingChains])
    const loading = (api: ApiMarket) => pending.has(api.chain_id) || prices.pending.has(chainKey(api.chain_id, api.loan_token))
    return buildMarketRows(markets ?? [], states.byKey, tokens, prices, loading, (api) => prices.failed.has(chainKey(api.chain_id, api.loan_token)), states.rateMissing)
      .map((row) => {
        const borrow = merkl.market(row.chainId, row.id, 'borrow')
        const collateral = merkl.market(row.chainId, row.id, 'collateral')
        return {
          ...row,
          supplyRewards: merkl.market(row.chainId, row.id, 'supply'),
          borrowRewards: { campaigns: [...borrow.campaigns, ...collateral.campaigns], apr: borrow.apr + collateral.apr, openApr: borrow.openApr + collateral.openApr },
        }
      })
  }, [markets, states.byKey, states.rateMissing, states.pendingChains, tokens, prices, merkl])
  // Rows whose state or loan-token decimals are missing once reads settled have no size: call them out.
  const incomplete = useMemo(() => incompleteByChain(rows), [rows])
  const retry = useCallback((chainIds: number[]) => {
    if (listed.error || listed.partial) void listed.refetch()
    states.retry(chainIds)
    tokens.refetch(chainIds)
    prices.retry()
  }, [listed, states, tokens, prices])
  return {
    rows,
    // Rows render as soon as the listing is in; chains still reading fill in on their own.
    isLoading: listed.isLoading,
    /** Some rows are still waiting for on-chain data or prices: an empty filter result is not final yet. */
    settling: rows.some((row) => row.data === 'loading'),
    error: listed.error ?? states.error,
    listingIncomplete: !!listed.partial || (!!listed.error && !!listed.data),
    incomplete,
    retry,
    /** Merkl incentives could not be loaded: reward badges are missing, not absent. */
    rewardsError: !!merkl.error,
    rewardsPartial: merkl.partial,
  }
}

export type VaultRow = ApiVault & {
  assetToken?: TokenMeta
  assetPrice?: number
  totalAssets?: bigint
  apy?: number | null
  /** The APY request failed (not merely pending or null). */
  apyFailed: boolean
  /** Merkl incentives for depositors. */
  rewards?: Rewards
  data: RowData
  tvlUsd: number | null
  curatorInfo?: ApiCurator
}

/**
 * `apyFor` narrows which vaults get a (one-request-per-vault) APY lookup, e.g. skip the small vaults the
 * list hides by default; it is re-evaluated as TVL arrives.
 */
export function useVaultRows(chains: number | number[], apyFor: (vault: { key: string; tvlUsd: number | null }) => boolean = () => true) {
  const chainIds = asChains(chains)
  const listed = useListedVaultsMulti(chainIds)
  const vaults = listed.data?.map((vault) => ({ chainId: vault.chainId, address: vault.address })) ?? []
  const totals = useOnchainVaultAssetsMulti(vaults)
  const assets = listed.data?.map((vault) => ({ chainId: vault.chainId, address: vault.asset as Address })) ?? []
  const tokens = useOnchainTokensMulti(assets)
  const prices = useTokenPricesMulti(assets)
  // APY averages are one request per vault; start them once prices settle so TVL renders first, and only
  // for the vaults the caller will show.
  const pendingChains = useMemo(() => new Set([...totals.pendingChains, ...tokens.pendingChains]), [totals.pendingChains, tokens.pendingChains])
  const vaultLoading = useCallback(
    (vault: ApiVault) => pendingChains.has(vault.chainId) || prices.pending.has(chainKey(vault.chainId, vault.asset)),
    [pendingChains, prices],
  )
  // A vault qualifies for an APY request once its own TVL is settled (known, or unknowable for lack of a
  // price), so neither another chain's slow price nor a not-yet-read TVL decides it.
  // Eligibility is sticky: a vault that briefly reads as loading again (its chain's token batch grows when the
  // second listing lands) keeps its in-flight APY request instead of cancelling and re-sending it.
  const apyEligible = useRef(new Set<string>())
  const apyVaults = useMemo(() => {
    if (!listed.data) return undefined
    return listed.data.filter((vault) => {
      const k = chainKey(vault.chainId, vault.address)
      if (apyEligible.current.has(k)) return true
      if (vaultLoading(vault)) return false
      const totalAssets = totals.byKey.get(chainKey(vault.chainId, vault.address))
      const eligible = apyFor({ key: `morpho:${k}`, tvlUsd: toUsd(totalAssets, lookupOn(tokens, vault.chainId, vault.asset)?.decimals, lookupOn(prices, vault.chainId, vault.asset)) })
      if (eligible) apyEligible.current.add(k)
      return eligible
    })
  }, [listed.data, vaultLoading, prices, totals.byKey, tokens, apyFor])
  const apys = useVaultApys(apyVaults)
  const curators = useCurators(chainIds.some(isMorphoIndexed))
  const merkl = useMerklRewards(chainIds.some(isMorphoIndexed))
  const rows = useMemo<VaultRow[]>(() => (listed.data ?? []).map((vault) => {
    const totalAssets = totals.byKey.get(chainKey(vault.chainId, vault.address))
    const assetToken = lookupOn(tokens, vault.chainId, vault.asset)
    const assetPrice = lookupOn(prices, vault.chainId, vault.asset)
    return {
      ...vault,
      totalAssets,
      apy: apys.byKey.get(chainKey(vault.chainId, vault.address)),
      apyFailed: apys.failed.has(chainKey(vault.chainId, vault.address)),
      rewards: merkl.vault(vault.chainId, vault.address),
      data: vaultLoading(vault) ? 'loading' as const
        : totalAssets != null && assetToken && !prices.failed.has(chainKey(vault.chainId, vault.asset)) ? 'ready' as const : 'missing' as const,
      assetToken,
      assetPrice,
      tvlUsd: toUsd(totalAssets, assetToken?.decimals, assetPrice),
      curatorInfo: vault.curator ? curators.get(chainKey(vault.chainId, vault.curator)) : undefined,
    }
  }), [listed.data, totals, apys, tokens, prices, curators, vaultLoading, merkl])
  const incomplete = useMemo(() => incompleteByChain(rows), [rows])
  const retry = useCallback((chainIds: number[]) => {
    listed.refetch()
    if (curators.partial) void curators.refetch()
    totals.retry(chainIds)
    tokens.refetch(chainIds)
    prices.retry()
  }, [listed, totals, tokens, prices, curators])
  return {
    rows,
    isLoading: listed.isLoading,
    error: listed.error,
    partialError: listed.partialError ?? (curators.partial ? 'Morpho curator data is incomplete.' : null),
    /** Listing versions still arriving: rows and counts are incomplete, an empty result is not final. */
    listingWaiting: listed.waiting,
    apyLoaded: apys.loaded,
    apyTotal: apyVaults?.length ?? 0,
    apyFailed: apys.failed.size,
    retryApy: apys.retry,
    settling: rows.some((row) => row.data === 'loading'),
    incomplete,
    retry,
    rewardsError: !!merkl.error,
    rewardsPartial: merkl.partial,
  }
}
