import { requireMorpho } from '@/lib/chains'
import { AccrualPosition, type MarketId } from '@morpho-org/blue-sdk'
import { blueAbi } from '@morpho-org/blue-sdk-viem'
import { useMarket, usePosition } from '@morpho-org/blue-sdk-wagmi'
import { useMemo } from 'react'
import { erc20Abi, type Address, type Hex } from 'viem'
import { useAccount, useReadContract, useReadContracts } from 'wagmi'
import { lookup, useTokenPrices } from '@/lib/morpho-api/hooks'
import { useOnchainTokens } from '@/lib/morpho-api/onchain'
import { accrualTimestamp } from './accrual'

/** Live on-chain view of one market and the connected account's position, balances and allowances. */
export function useMarketDetail(chainId: number, marketId: Hex) {
  const { address: user } = useAccount()
  const market = useMarket({ marketId: marketId as MarketId, chainId, query: { refetchInterval: 30_000 } })
  const position = usePosition({ user, marketId: marketId as MarketId, chainId, query: { enabled: !!user } })
  const params = market.data?.params
  const tokens = useOnchainTokens(chainId, [params?.loanToken, params?.collateralToken])
  const prices = useTokenPrices(chainId, [params?.loanToken, params?.collateralToken])
  const morpho = requireMorpho(chainId).morpho

  // A price or rate read can fail while the immutable approval targets are still available.
  const immutable = useReadContract({
    chainId, account: user, address: morpho, abi: blueAbi, functionName: 'idToMarketParams', args: [marketId],
    query: { enabled: !!user && !params && market.isError && marketId.length === 66, staleTime: Infinity },
  })

  const balances = useReadContracts({
    contracts: params && user ? [
      { chainId, address: params.loanToken, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
      { chainId, address: params.collateralToken, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
    ] : [],
    query: { enabled: !!params && !!user },
  })

  const accrual = useMemo(() => {
    if (!market.data) return undefined
    // A connected account whose position has not loaded (pending, paused offline, failed) has an unknown
    // position, not an empty one: never present it as zero debt / infinite health.
    if (user && !position.data) return undefined
    const base = position.data ?? { user: user ?? ('0x0000000000000000000000000000000000000000' as Address), marketId: market.data.id, supplyShares: 0n, borrowShares: 0n, collateral: 0n }
    return new AccrualPosition(base, market.data).accrueInterest(accrualTimestamp(market.data.lastUpdate))
  }, [market.data, position.data, user])

  return {
    user,
    morpho,
    loanToken: params?.loanToken ?? immutable.data?.[0],
    collateralToken: params?.collateralToken ?? immutable.data?.[1],
    market: accrual?.market ?? market.data,
    position: accrual,
    isLoading: market.isPending,
    /** The account's position could not be read (yet): views show "—" and actions stay disabled. */
    positionUnknown: !!user && !position.data,
    error: market.error,
    loan: lookup(tokens, params?.loanToken),
    /** The loan token's decimals could not be read; amount views should say so instead of loading forever. */
    loanTokenFailed: !!params && tokens.failed.has(params.loanToken.toLowerCase()),
    retryTokens: () => tokens.refetch(),
    collateral: lookup(tokens, params?.collateralToken),
    loanPrice: lookup(prices, params?.loanToken),
    collateralPrice: lookup(prices, params?.collateralToken),
    loanBalance: balances.data?.[0]?.result as bigint | undefined,
    collateralBalance: balances.data?.[1]?.result as bigint | undefined,
  }
}
