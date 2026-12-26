import type { Market, MarketId } from '@morpho-org/blue-sdk'
import { useMemo } from 'react'
import { zeroAddress, type Address, type Hex } from 'viem'
import { toUsd } from '@/lib/format'
import { lookup, useCurators, useListedMarkets, useListedVaults, useTokenPrices, useVaultApys } from './hooks'
import { useOnchainMarkets, useOnchainTokens, useOnchainVaultAssets, type TokenMeta } from './onchain'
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
}

export function buildMarketRows(
  chainId: number,
  markets: ApiMarket[],
  states: Map<MarketId, Market>,
  tokens: Map<string, TokenMeta>,
  prices: Map<string, number>,
): MarketRow[] {
  return markets.map((api) => {
    const market = states.get(api.market_id as MarketId)
    const loan = lookup(tokens, api.loan_token)
    const loanPrice = lookup(prices, api.loan_token)
    return {
      id: api.market_id,
      chainId,
      api,
      market,
      loan,
      collateral: lookup(tokens, api.collateral_token),
      loanPrice,
      collateralPrice: lookup(prices, api.collateral_token),
      lltv: api.lltv_wad,
      supplyUsd: toUsd(market?.totalSupplyAssets, loan?.decimals, loanPrice),
      borrowUsd: toUsd(market?.totalBorrowAssets, loan?.decimals, loanPrice),
      liquidityUsd: toUsd(market?.liquidity, loan?.decimals, loanPrice),
      utilization: market?.utilization,
      supplyApy: market?.supplyApy,
      borrowApy: market?.borrowApy,
    }
  })
}

/** Listed, non-idle Blue markets on a chain with live state, token metadata and USD prices. */
export function useMarketRows(chainId: number) {
  const listed = useListedMarkets(chainId)
  const markets = useMemo(
    () => listed.data?.filter((market) => market.collateral_token !== zeroAddress && market.lltv_wad > 0n),
    [listed.data],
  )
  const states = useOnchainMarkets(chainId, markets)
  const tokens = useOnchainTokens(chainId, markets?.flatMap((m) => [m.loan_token, m.collateral_token]) ?? [])
  // Only loan-token prices are needed for list sizing; collateral prices are fetched on detail pages.
  const prices = useTokenPrices(chainId, markets?.map((m) => m.loan_token) ?? [])
  const rows = useMemo(
    () => buildMarketRows(chainId, markets ?? [], states.byId, tokens, prices),
    [chainId, markets, states.byId, tokens, prices],
  )
  return { rows, isLoading: listed.isLoading || states.isLoading, error: listed.error ?? states.error }
}

export type VaultRow = ApiVault & {
  assetToken?: TokenMeta
  assetPrice?: number
  totalAssets?: bigint
  apy?: number | null
  tvlUsd: number | null
  curatorInfo?: ApiCurator
}

export function useVaultRows(chainId: number) {
  const listed = useListedVaults(chainId)
  const vaults = listed.data?.map((vault) => vault.address) ?? []
  const totals = useOnchainVaultAssets(chainId, vaults)
  const assets = listed.data?.map((vault) => vault.asset as Address) ?? []
  const tokens = useOnchainTokens(chainId, assets)
  const prices = useTokenPrices(chainId, assets)
  // APY averages are one request per vault; start them after the few price requests so TVL renders first.
  const apys = useVaultApys(chainId, prices.size > 0 || assets.length === 0 ? listed.data : undefined)
  const curators = useCurators()
  const rows = useMemo<VaultRow[]>(() => (listed.data ?? []).map((vault) => {
    const totalAssets = totals.byAddress.get(vault.address.toLowerCase())
    const assetToken = lookup(tokens, vault.asset)
    const assetPrice = lookup(prices, vault.asset)
    return {
      ...vault,
      totalAssets,
      apy: lookup(apys.byAddress, vault.address),
      assetToken,
      assetPrice,
      tvlUsd: toUsd(totalAssets, assetToken?.decimals, assetPrice),
      curatorInfo: vault.curator ? curators.get(`${chainId}:${vault.curator.toLowerCase()}`) : undefined,
    }
  }), [chainId, listed.data, totals, apys, tokens, prices, curators])
  return { rows, isLoading: listed.isLoading || totals.isLoading, error: listed.error, partialError: listed.partialError, apyLoaded: apys.loaded, total: vaults.length }
}
