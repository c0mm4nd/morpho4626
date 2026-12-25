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

/** Live market state for many markets through wagmi's multicall batching. */
export function useOnchainMarkets(chainId: number, markets: ApiMarket[] | undefined) {
  const addresses = chainAddresses(chainId)
  const list = markets ?? []
  const contracts = addresses ? list.flatMap((market) => [
    { address: addresses.morpho, abi: blueAbi, functionName: 'market', args: [market.market_id], chainId } as const,
    { address: addresses.adaptiveCurveIrm, abi: adaptiveCurveIrmAbi, functionName: 'rateAtTarget', args: [market.market_id], chainId } as const,
  ]) : []
  const query = useReadContracts({ contracts, query: { enabled: contracts.length > 0, staleTime: minute } })
  const byId = useMemo(() => {
    const result = new Map<MarketId, Market>()
    if (!query.data || !addresses) return result
    list.forEach((api, index) => {
      const state = query.data[index * 2]
      const rate = query.data[index * 2 + 1]
      if (state?.status !== 'success') return
      const [totalSupplyAssets, totalSupplyShares, totalBorrowAssets, totalBorrowShares, lastUpdate, fee] = state.result as readonly bigint[]
      result.set(api.market_id as MarketId, new Market({
        params: toMarketParams(api),
        totalSupplyAssets: totalSupplyAssets!,
        totalSupplyShares: totalSupplyShares!,
        totalBorrowAssets: totalBorrowAssets!,
        totalBorrowShares: totalBorrowShares!,
        lastUpdate: lastUpdate!,
        fee: fee!,
        rateAtTarget: api.irm_address === addresses.adaptiveCurveIrm && rate?.status === 'success' ? (rate.result as bigint) : undefined,
      }))
    })
    return result
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, markets])
  return { byId, isLoading: query.isLoading, error: query.error, refetch: query.refetch }
}

export type TokenMeta = Pick<ApiToken, 'address' | 'symbol' | 'decimals' | 'logo_uri'>

const logoFor = (symbol: string | undefined) =>
  symbol ? `https://cdn.morpho.org/assets/logos/${symbol.toLowerCase()}.svg` : undefined

/** ERC20 symbol/decimals in one multicall. Logos come from Morpho's CDN and fall back to initials. */
export function useOnchainTokens(chainId: number, tokens: (Address | undefined)[]) {
  const unique = [...new Set(tokens.filter((t): t is Address => !!t))]
  const contracts = unique.flatMap((address) => [
    { address, abi: erc20Abi, functionName: 'symbol', chainId } as const,
    { address, abi: erc20Abi, functionName: 'decimals', chainId } as const,
  ])
  const query = useReadContracts({ contracts, query: { enabled: unique.length > 0, staleTime: Infinity } })
  return useMemo(() => {
    const byAddress = new Map<string, TokenMeta>()
    unique.forEach((address, index) => {
      const symbol = query.data?.[index * 2]
      const decimals = query.data?.[index * 2 + 1]
      if (decimals?.status !== 'success') return
      const sym = symbol?.status === 'success' ? String(symbol.result) : undefined
      byAddress.set(address.toLowerCase(), { address, symbol: sym ?? null, decimals: Number(decimals.result), logo_uri: logoFor(sym) })
    })
    return byAddress
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, unique.join()])
}

export function useOnchainVaultAssets(chainId: number, vaults: Address[]) {
  const contracts = vaults.map((address) => ({ address, abi: erc4626Abi, functionName: 'totalAssets', chainId } as const))
  const query = useReadContracts({ contracts, query: { enabled: vaults.length > 0, staleTime: minute } })
  return useMemo(() => {
    const byAddress = new Map<string, bigint>()
    vaults.forEach((address, index) => {
      const result = query.data?.[index]
      if (result?.status === 'success') byAddress.set(address.toLowerCase(), result.result as bigint)
    })
    return { byAddress, isLoading: query.isLoading }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, vaults.join()])
}
