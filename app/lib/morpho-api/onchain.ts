import { isMorphoIndexed, morphoAddresses } from '@/lib/chains'
import { Market, type MarketId } from '@morpho-org/blue-sdk'
import { adaptiveCurveIrmAbi, blueAbi } from '@morpho-org/blue-sdk-viem'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, erc20Abi, erc4626Abi, type Address } from 'viem'
import { useConfig } from 'wagmi'
import { multicall, readContracts } from 'wagmi/actions'
import { hashFn } from 'wagmi/query'
import { toMarketParams, useTokens } from './hooks'
import type { ApiMarket, ApiToken } from './rest'

const minute = 60_000

/** `chainId:lowercase-address` — the key every multi-chain map in the data layer uses. */
export const chainKey = (chainId: number, address: string) => `${chainId}:${address.toLowerCase()}`

/** `optional`: a revert is normal for some contracts (e.g. `symbol()` on bytes32 tokens), not missing data. */
type ChainCall = { chainId: number; address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[]; optional?: boolean }
type CallResult = { status: 'success'; result: unknown } | { status: 'failure'; error: Error }

type KeyedCall = Omit<ChainCall, 'abi'>

/** The node answered and the contract reverted (as opposed to an HTTP / network / timeout failure). */
const isRevert = (error: Error) => error instanceof BaseError && !!error.walk((e) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError)

/** A batch with a failed required call (optional calls are flagged in the key, so this works off the cache). */
const incomplete = (keyCalls: KeyedCall[], data: CallResult[] | undefined) =>
  !!data && keyCalls.some((call, i) => !call.optional && data[i]?.status === 'failure')

/** Worth re-reading: failed outright, or answered with required calls missing. Healthy batches are left alone. */
const needsRead = (query: { queryKey: readonly unknown[]; state: { status: string; data?: unknown } }) =>
  query.state.status === 'error' || incomplete(query.queryKey[3] as KeyedCall[], query.state.data as CallResult[] | undefined)

/**
 * Multicall per chain as independent queries (keyed by `scope` + chain), so a slow or failing chain never
 * holds back the others. Results come back aligned with `calls` (undefined while that chain is loading).
 * - A batch in which every call failed is an RPC outage: it throws so react-query retries and never caches it.
 * - A batch with some required calls failed is kept but treated as stale and re-read every 20 s until whole;
 *   a batch that failed outright is re-tried with backoff from 30 s, so a recovered RPC heals without a click.
 */
export function useChainReads(scope: string, calls: ChainCall[], staleTime: number, atomic = false) {
  const config = useConfig()
  const groups = useMemo(() => {
    const byChain = new Map<number, number[]>()
    calls.forEach((call, index) => byChain.set(call.chainId, [...(byChain.get(call.chainId) ?? []), index]))
    return [...byChain.entries()].map(([chainId, indices]) => ({ chainId, indices }))
  }, [calls])
  const combine = useCallback((results: { data?: CallResult[]; isPending: boolean; isError: boolean }[]) => {
    const data: (CallResult | undefined)[] = new Array(calls.length)
    results.forEach((result, g) => groups[g]?.indices.forEach((index, i) => { data[index] = result.data?.[i] }))
    return {
      data,
      isLoading: results.some((r) => r.isPending),
      /** Chains whose reads failed outright (after retries) and have nothing cached. */
      failedChains: groups.filter((_, g) => results[g]?.isError && !results[g]?.data).map((group) => group.chainId),
      /** Chains with no answer yet: rows there are still loading, not empty. */
      pendingChains: groups.filter((_, g) => results[g]?.isPending).map((group) => group.chainId),
    }
  }, [calls, groups])
  const queries = useQueries({
    queries: groups.map(({ chainId, indices }) => ({
      queryKey: ['chain-reads', scope, chainId, indices.map((i): KeyedCall => {
        const { abi: _abi, optional, ...call } = calls[i]!
        return optional ? { ...call, optional } : call
      })],
      queryKeyHashFn: hashFn,
      queryFn: async () => {
        const contracts = indices.map((i) => {
          const { optional: _optional, ...call } = calls[i]!
          return call
        })
        // For dependent figures (Spark cash and debt), never split or fall back to independent latest calls.
        const results = (atomic
          ? await multicall(config, { chainId, contracts: contracts as never, allowFailure: true, batchSize: 0 })
          : await readContracts(config, { contracts: contracts as never, allowFailure: true, batchSize: 4096 })) as CallResult[]
        // Every call failing is an outage, unless every failure is a contract revert (e.g. probing asset() on
        // collateral that simply is not ERC-4626): those are answers, not transport errors.
        if (results.length > 0 && results.every((r) => r.status === 'failure') && !results.every((r) => r.status === 'failure' && isRevert(r.error))) {
          throw results[0]!.status === 'failure' ? results[0]!.error : new Error('RPC failed')
        }
        return results
      },
      staleTime: (query: { queryKey: readonly unknown[]; state: { status: string; data?: unknown } }) => (needsRead(query) ? 0 : staleTime),
      // A sustained outage backs off (30 s, 60 s, … up to 5 min) instead of hammering the RPC every round.
      refetchInterval: (query: { queryKey: readonly unknown[]; state: { status: string; data?: unknown; errorUpdateCount: number } }) =>
        (query.state.status === 'error' ? Math.min(300_000, 30_000 * 2 ** Math.max(0, query.state.errorUpdateCount - 1)) : needsRead(query) ? 20_000 : false),
      retry: 1,
    })),
    combine,
  })
  const client = useQueryClient()
  const retry = useCallback((chainIds?: number[]) => {
    for (const { chainId } of groups) {
      if (!chainIds || chainIds.includes(chainId)) void client.refetchQueries({ queryKey: ['chain-reads', scope, chainId], type: 'active', predicate: needsRead })
    }
  }, [client, groups, scope])
  return { ...queries, retry }
}

/** Live market state for many markets (any mix of chains), one Multicall3 batch per chain. */
export function useOnchainMarketsMulti(markets: ApiMarket[] | undefined) {
  const list = useMemo(() => (markets ?? []).filter((m) => morphoAddresses(m.chain_id)), [markets])
  const calls = useMemo(() => list.flatMap((market) => {
    const addresses = morphoAddresses(market.chain_id)!
    return [
      { address: addresses.morpho, abi: blueAbi, functionName: 'market', args: [market.market_id], chainId: market.chain_id },
      // Required for Adaptive Curve markets (without it the SDK would compute a 0% rate); informational otherwise.
      { address: addresses.adaptiveCurveIrm, abi: adaptiveCurveIrmAbi, functionName: 'rateAtTarget', args: [market.market_id], chainId: market.chain_id, optional: market.irm_address !== addresses.adaptiveCurveIrm },
    ]
  }), [list])
  const reads = useChainReads('markets', calls, minute)
  const { byKey, rateMissing } = useMemo(() => {
    const result = new Map<string, Market>()
    /** Adaptive Curve markets whose `rateAtTarget()` failed: their rates are unknown, not 0. */
    const rateMissing = new Set<string>()
    list.forEach((api, index) => {
      const state = reads.data[index * 2]
      const rate = reads.data[index * 2 + 1]
      if (state?.status !== 'success') return
      if (api.irm_address === morphoAddresses(api.chain_id)!.adaptiveCurveIrm && rate?.status !== 'success') rateMissing.add(chainKey(api.chain_id, api.market_id))
      const [totalSupplyAssets, totalSupplyShares, totalBorrowAssets, totalBorrowShares, lastUpdate, fee] = state.result as readonly bigint[]
      result.set(chainKey(api.chain_id, api.market_id), new Market({
        params: toMarketParams(api),
        totalSupplyAssets: totalSupplyAssets!,
        totalSupplyShares: totalSupplyShares!,
        totalBorrowAssets: totalBorrowAssets!,
        totalBorrowShares: totalBorrowShares!,
        lastUpdate: lastUpdate!,
        fee: fee!,
        rateAtTarget: api.irm_address === morphoAddresses(api.chain_id)!.adaptiveCurveIrm && rate?.status === 'success' ? (rate.result as bigint) : undefined,
      }))
    })
    return { byKey: result, rateMissing }
  }, [reads.data, list])
  return {
    byKey,
    rateMissing,
    isLoading: reads.isLoading,
    error: reads.failedChains.length && reads.failedChains.length === new Set(list.map((m) => m.chain_id)).size ? new Error('On-chain reads failed') : null,
    failedChains: reads.failedChains,
    pendingChains: reads.pendingChains,
    retry: reads.retry,
  }
}

/** Single-chain view keyed by market id (detail pages, vault allocations). */
export function useOnchainMarkets(chainId: number, markets: ApiMarket[] | undefined) {
  const multi = useOnchainMarketsMulti(markets)
  const { byId, rateMissing } = useMemo(() => {
    const result = new Map<MarketId, Market>()
    const missing = new Set<string>()
    multi.byKey.forEach((market, key) => {
      if (key.startsWith(`${chainId}:`)) result.set(key.slice(key.indexOf(':') + 1) as MarketId, market)
    })
    multi.rateMissing.forEach((key) => key.startsWith(`${chainId}:`) && missing.add(key.slice(key.indexOf(':') + 1)))
    return { byId: result, rateMissing: missing }
  }, [multi.byKey, multi.rateMissing, chainId])
  return { byId, /** Market ids (lowercase) whose rate is unknown. */ rateMissing, isLoading: multi.isLoading, error: multi.error, refetch: () => multi.retry() }
}

export type TokenMeta = Pick<ApiToken, 'address' | 'symbol' | 'decimals' | 'logo_uri'> & { chainId?: number }
export type ChainToken = { chainId: number; address: Address }

export type TokenMap = Map<string, TokenMeta> & {
  /** Keys whose `decimals()` read failed (or whose whole batch failed): settled, will not appear by waiting. */
  failed: Set<string>
  /** Chains whose token reads failed outright. */
  failedChains: number[]
  /** Chains whose token reads have not answered yet. */
  pendingChains: number[]
  refetch: (chainIds?: number[]) => void
}

/** ERC20 symbol/decimals for tokens on any chains, keyed by `chainKey`. Logos from Morpho's CDN. */
export function useOnchainTokensMulti(tokens: (ChainToken | undefined)[]) {
  const signature = tokens.map((t) => (t?.address ? chainKey(t.chainId, t.address) : '')).join()
  const unique = useMemo(
    () => [...new Map(tokens.filter((t): t is ChainToken => !!t?.address).map((t) => [chainKey(t.chainId, t.address), t])).values()],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  )
  const calls = useMemo(() => unique.flatMap(({ chainId, address }) => [
    { address, abi: erc20Abi, functionName: 'symbol', chainId, optional: true },
    { address, abi: erc20Abi, functionName: 'decimals', chainId },
  ]), [unique])
  const reads = useChainReads('tokens', calls, Infinity)
  const { retry } = reads
  return useMemo(() => {
    const failedChains = new Set(reads.failedChains)
    const byKey = Object.assign(new Map<string, TokenMeta>(), { failed: new Set<string>(), failedChains: reads.failedChains, pendingChains: reads.pendingChains, refetch: retry }) as TokenMap
    unique.forEach(({ chainId, address }, index) => {
      const symbol = reads.data[index * 2]
      const decimals = reads.data[index * 2 + 1]
      if (decimals?.status === 'failure' || failedChains.has(chainId)) byKey.failed.add(chainKey(chainId, address))
      if (decimals?.status !== 'success') return
      const sym = symbol?.status === 'success' ? String(symbol.result) : undefined
      byKey.set(chainKey(chainId, address), { chainId, address, symbol: sym ?? null, decimals: Number(decimals.result) })
    })
    return byKey
  }, [reads.data, reads.failedChains, reads.pendingChains, retry, unique])
}

/** Use the API logo on detail pages, keeping symbol and precision from the contract.
 * Large allocation tables fall back to the shared resolver without per-asset API requests. */
export function useOnchainTokens(chainId: number, tokens: (Address | undefined)[]) {
  const logos = useTokens(chainId, tokens.length <= 2 && isMorphoIndexed(chainId) ? tokens : [])
  const multi = useOnchainTokensMulti(tokens.map((address) => (address ? { chainId, address } : undefined)))
  return useMemo(() => {
    const strip = (key: string) => key.slice(key.indexOf(':') + 1)
    const byAddress = Object.assign(new Map<string, TokenMeta>(), { failed: new Set([...multi.failed].map(strip)), failedChains: multi.failedChains, pendingChains: multi.pendingChains, refetch: multi.refetch }) as TokenMap
    multi.forEach((token, key) => {
      const api = logos.get(strip(key))
      const matches = api?.chain_id === chainId && api.address.toLowerCase() === strip(key)
      byAddress.set(strip(key), matches ? { ...token, logo_uri: api.logo_uri } : token)
    })
    return byAddress
  }, [multi, logos])
}

/** ERC-4626 totalAssets for vaults on any chains, keyed by `chainKey`. */
export function useOnchainVaultAssetsMulti(vaults: ChainToken[]) {
  const signature = vaults.map((v) => chainKey(v.chainId, v.address)).join()
  const calls = useMemo(
    () => vaults.map(({ chainId, address }) => ({ address, abi: erc4626Abi, functionName: 'totalAssets', chainId })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  )
  const reads = useChainReads('vault-assets', calls, minute)
  return useMemo(() => {
    const byKey = new Map<string, bigint>()
    calls.forEach(({ chainId, address }, index) => {
      const result = reads.data[index]
      if (result?.status === 'success') byKey.set(chainKey(chainId, address), result.result as bigint)
    })
    return { byKey, isLoading: reads.isLoading, failedChains: reads.failedChains, pendingChains: reads.pendingChains, retry: reads.retry }
  }, [reads.data, reads.isLoading, reads.failedChains, reads.pendingChains, reads.retry, calls])
}
