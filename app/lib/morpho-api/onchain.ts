import { getChainAddresses, Market, type MarketId } from '@morpho-org/blue-sdk'
import { adaptiveCurveIrmAbi, blueAbi } from '@morpho-org/blue-sdk-viem'
import { useMemo } from 'react'
import { erc20Abi, erc4626Abi, type Address } from 'viem'
import { useReadContracts } from 'wagmi'
import { toMarketParams } from './hooks'
import type { ApiMarket, ApiToken } from './rest'

const minute = 60_000

function chainAddresses(chainId: number) {
  try {
    return getChainAddresses(chainId)
  } catch {
    return undefined
  }
}

/** `chainId:lowercase-address` — the key every multi-chain map in the data layer uses. */
export const chainKey = (chainId: number, address: string) => `${chainId}:${address.toLowerCase()}`

/**
 * Live market state for many markets (any mix of chains). wagmi groups contracts by `chainId` and batches
 * each group into that chain's Multicall3, so one hook covers every chain.
 */
export function useOnchainMarketsMulti(markets: ApiMarket[] | undefined) {
  const list = useMemo(() => (markets ?? []).filter((m) => chainAddresses(m.chain_id)), [markets])
  const contracts = list.flatMap((market) => {
    const addresses = chainAddresses(market.chain_id)!
    return [
      { address: addresses.morpho, abi: blueAbi, functionName: 'market', args: [market.market_id], chainId: market.chain_id } as const,
      { address: addresses.adaptiveCurveIrm, abi: adaptiveCurveIrmAbi, functionName: 'rateAtTarget', args: [market.market_id], chainId: market.chain_id } as const,
    ]
  })
  const query = useReadContracts({ contracts, query: { enabled: contracts.length > 0, staleTime: minute } })
  const byKey = useMemo(() => {
    const result = new Map<string, Market>()
    if (!query.data) return result
    list.forEach((api, index) => {
      const state = query.data[index * 2]
      const rate = query.data[index * 2 + 1]
      if (state?.status !== 'success') return
      const [totalSupplyAssets, totalSupplyShares, totalBorrowAssets, totalBorrowShares, lastUpdate, fee] = state.result as readonly bigint[]
      result.set(chainKey(api.chain_id, api.market_id), new Market({
        params: toMarketParams(api),
        totalSupplyAssets: totalSupplyAssets!,
        totalSupplyShares: totalSupplyShares!,
        totalBorrowAssets: totalBorrowAssets!,
        totalBorrowShares: totalBorrowShares!,
        lastUpdate: lastUpdate!,
        fee: fee!,
        rateAtTarget: api.irm_address === chainAddresses(api.chain_id)!.adaptiveCurveIrm && rate?.status === 'success' ? (rate.result as bigint) : undefined,
      }))
    })
    return result
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, list])
  return { byKey, isLoading: query.isLoading, error: query.error, refetch: query.refetch }
}

/** Single-chain view keyed by market id (detail pages, vault allocations). */
export function useOnchainMarkets(chainId: number, markets: ApiMarket[] | undefined) {
  const multi = useOnchainMarketsMulti(markets)
  const byId = useMemo(() => {
    const result = new Map<MarketId, Market>()
    multi.byKey.forEach((market, key) => {
      if (key.startsWith(`${chainId}:`)) result.set(key.slice(key.indexOf(':') + 1) as MarketId, market)
    })
    return result
  }, [multi.byKey, chainId])
  return { byId, isLoading: multi.isLoading, error: multi.error, refetch: multi.refetch }
}

export type TokenMeta = Pick<ApiToken, 'address' | 'symbol' | 'decimals' | 'logo_uri'>
export type ChainToken = { chainId: number; address: Address }

const logoFor = (symbol: string | undefined) =>
  symbol ? `https://cdn.morpho.org/assets/logos/${symbol.toLowerCase()}.svg` : undefined

export type TokenMap = Map<string, TokenMeta> & {
  /** Keys whose `decimals()` read failed (or whose whole batch failed): settled, will not appear by waiting. */
  failed: Set<string>
  refetch: () => void
}

/** ERC20 symbol/decimals for tokens on any chains, keyed by `chainKey`. Logos from Morpho's CDN. */
export function useOnchainTokensMulti(tokens: (ChainToken | undefined)[]) {
  const unique = [...new Map(tokens.filter((t): t is ChainToken => !!t?.address).map((t) => [chainKey(t.chainId, t.address), t])).values()]
  const contracts = unique.flatMap(({ chainId, address }) => [
    { address, abi: erc20Abi, functionName: 'symbol', chainId } as const,
    { address, abi: erc20Abi, functionName: 'decimals', chainId } as const,
  ])
  const query = useReadContracts({ contracts, query: { enabled: unique.length > 0, staleTime: Infinity } })
  const { refetch } = query
  return useMemo(() => {
    const byKey = Object.assign(new Map<string, TokenMeta>(), { failed: new Set<string>(), refetch: () => void refetch() }) as TokenMap
    unique.forEach(({ chainId, address }, index) => {
      const symbol = query.data?.[index * 2]
      const decimals = query.data?.[index * 2 + 1]
      if (decimals?.status === 'failure' || (!query.data && query.isError)) byKey.failed.add(chainKey(chainId, address))
      if (decimals?.status !== 'success') return
      const sym = symbol?.status === 'success' ? String(symbol.result) : undefined
      byKey.set(chainKey(chainId, address), { address, symbol: sym ?? null, decimals: Number(decimals.result), logo_uri: logoFor(sym) })
    })
    return byKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, query.isError, refetch, unique.map((t) => chainKey(t.chainId, t.address)).join()])
}

/** Single-chain view keyed by lowercase address. */
export function useOnchainTokens(chainId: number, tokens: (Address | undefined)[]) {
  const multi = useOnchainTokensMulti(tokens.map((address) => (address ? { chainId, address } : undefined)))
  return useMemo(() => {
    const strip = (key: string) => key.slice(key.indexOf(':') + 1)
    const byAddress = Object.assign(new Map<string, TokenMeta>(), { failed: new Set([...multi.failed].map(strip)), refetch: multi.refetch }) as TokenMap
    multi.forEach((token, key) => byAddress.set(strip(key), token))
    return byAddress
  }, [multi])
}

/** ERC-4626 totalAssets for vaults on any chains, keyed by `chainKey`. */
export function useOnchainVaultAssetsMulti(vaults: ChainToken[]) {
  const contracts = vaults.map(({ chainId, address }) => ({ address, abi: erc4626Abi, functionName: 'totalAssets', chainId } as const))
  const query = useReadContracts({ contracts, query: { enabled: vaults.length > 0, staleTime: minute } })
  return useMemo(() => {
    const byKey = new Map<string, bigint>()
    vaults.forEach(({ chainId, address }, index) => {
      const result = query.data?.[index]
      if (result?.status === 'success') byKey.set(chainKey(chainId, address), result.result as bigint)
    })
    return { byKey, isLoading: query.isLoading }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, vaults.map((v) => chainKey(v.chainId, v.address)).join()])
}
