import type { Market } from '@morpho-org/blue-sdk'
import { useMemo } from 'react'
import { zeroAddress, type Address, type Hex } from 'viem'
import { toUsd } from '@/lib/format'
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
}

export function buildMarketRows(
  markets: ApiMarket[],
  states: Map<string, Market>,
  tokens: Map<string, TokenMeta>,
  prices: Map<string, number>,
): MarketRow[] {
  return markets.map((api) => {
    const chainId = api.chain_id
    const market = states.get(chainKey(chainId, api.market_id))
    const loan = lookupOn(tokens, chainId, api.loan_token)
    const loanPrice = lookupOn(prices, chainId, api.loan_token)
    return {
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
      supplyApy: market?.supplyApy,
      borrowApy: market?.borrowApy,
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
  const rows = useMemo(
    () => buildMarketRows(markets ?? [], states.byKey, tokens, prices),
    [markets, states.byKey, tokens, prices],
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

export function useVaultRows(chains: number | number[]) {
  const chainIds = asChains(chains)
  const listed = useListedVaultsMulti(chainIds)
  const vaults = listed.data?.map((vault) => ({ chainId: vault.chainId, address: vault.address })) ?? []
  const totals = useOnchainVaultAssetsMulti(vaults)
  const assets = listed.data?.map((vault) => ({ chainId: vault.chainId, address: vault.asset as Address })) ?? []
  const tokens = useOnchainTokensMulti(assets)
  const prices = useTokenPricesMulti(assets)
  // APY averages are one request per vault; start them after the few price requests so TVL renders first.
  const apys = useVaultApys(prices.size > 0 || assets.length === 0 ? listed.data : undefined)
  const curators = useCurators()
  const rows = useMemo<VaultRow[]>(() => (listed.data ?? []).map((vault) => {
    const totalAssets = totals.byKey.get(chainKey(vault.chainId, vault.address))
    const assetToken = lookupOn(tokens, vault.chainId, vault.asset)
    const assetPrice = lookupOn(prices, vault.chainId, vault.asset)
    return {
      ...vault,
      totalAssets,
      apy: apys.byKey.get(chainKey(vault.chainId, vault.address)),
      assetToken,
      assetPrice,
      tvlUsd: toUsd(totalAssets, assetToken?.decimals, assetPrice),
      curatorInfo: vault.curator ? curators.get(chainKey(vault.chainId, vault.curator)) : undefined,
    }
  }), [listed.data, totals, apys, tokens, prices, curators])
  return { rows, isLoading: listed.isLoading || totals.isLoading, error: listed.error, partialError: listed.partialError, apyLoaded: apys.loaded, total: vaults.length }
}
