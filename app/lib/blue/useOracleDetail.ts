import { useMemo } from 'react'
import { isFirstLoad } from '@/lib/query'
import { erc20Abi, erc4626Abi, parseAbi, zeroAddress, type Address } from 'viem'
import { useReadContracts } from 'wagmi'

const chainlinkOracleV2Abi = parseAbi([
  'function BASE_FEED_1() view returns (address)',
  'function BASE_FEED_2() view returns (address)',
  'function QUOTE_FEED_1() view returns (address)',
  'function QUOTE_FEED_2() view returns (address)',
  'function BASE_VAULT() view returns (address)',
  'function QUOTE_VAULT() view returns (address)',
  'function BASE_VAULT_CONVERSION_SAMPLE() view returns (uint256)',
  'function QUOTE_VAULT_CONVERSION_SAMPLE() view returns (uint256)',
  'function SCALE_FACTOR() view returns (uint256)',
  // IOracle: every Morpho oracle implements it, so its failure means the read failed, not "custom oracle".
  'function price() view returns (uint256)',
])
const aggregatorAbi = parseAbi([
  'function description() view returns (string)',
  'function decimals() view returns (uint8)',
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
])

const slots = ['BASE_FEED_1', 'BASE_FEED_2', 'QUOTE_FEED_1', 'QUOTE_FEED_2', 'BASE_VAULT', 'QUOTE_VAULT', 'BASE_VAULT_CONVERSION_SAMPLE', 'QUOTE_VAULT_CONVERSION_SAMPLE', 'SCALE_FACTOR', 'price'] as const
const PRICE = 9

/** The probe could not tell (RPC failure): `price()` itself did not answer. */
const unreadable = (data: readonly { status: string }[] | undefined) => !!data && data[PRICE]?.status !== 'success'

export type OracleFeed = { role: 'Base feed 1' | 'Base feed 2' | 'Quote feed 1' | 'Quote feed 2'; address: Address; description?: string; decimals?: number; answer?: bigint; updatedAt?: number }
export type OracleVault = { role: 'Base vault' | 'Quote vault'; address: Address; symbol?: string; sample?: bigint; converted?: bigint; decimals?: number; asset?: Address }
export type OracleDetail = { kind: 'chainlink-v2'; feeds: OracleFeed[]; vaults: OracleVault[]; scaleFactor?: bigint } | { kind: 'custom' }

/** Decodes MorphoChainlinkOracleV2 composition (feeds + vault conversions) and each feed's latest round. */
export function useOracleDetail(chainId: number, oracle: Address | undefined) {
  const config = useReadContracts({
    contracts: oracle && oracle !== zeroAddress ? slots.map((functionName) => ({ chainId, address: oracle, abi: chainlinkOracleV2Abi, functionName })) : [],
    // The composition never changes, but an unreadable answer must not be cached forever.
    query: {
      enabled: !!oracle && oracle !== zeroAddress,
      staleTime: (q: { state: { data?: readonly { status: string }[] } }) => (unreadable(q.state.data) ? 0 : Infinity),
      refetchInterval: (q: { state: { data?: readonly { status: string }[] } }) => (unreadable(q.state.data) ? 20_000 : false),
    },
  })
  const parsed = useMemo(() => {
    const data = config.data
    if (!data || unreadable(data)) return undefined
    if (data[0]?.status !== 'success' || data[8]?.status !== 'success') return { kind: 'custom' as const }
    const at = (i: number) => data[i]?.result
    const feeds = ([['Base feed 1', 0], ['Base feed 2', 1], ['Quote feed 1', 2], ['Quote feed 2', 3]] as const)
      .map(([role, i]) => ({ role, address: at(i) as Address }))
      .filter((f) => f.address && f.address !== zeroAddress)
    const vaults = ([['Base vault', 4, 6], ['Quote vault', 5, 7]] as const)
      .map(([role, i, j]) => ({ role, address: at(i) as Address, sample: at(j) as bigint }))
      .filter((v) => v.address && v.address !== zeroAddress)
    return { kind: 'chainlink-v2' as const, feeds, vaults, scaleFactor: at(8) as bigint }
  }, [config.data])

  const feedReads = useReadContracts({
    contracts: parsed?.kind === 'chainlink-v2' ? [
      ...parsed.feeds.flatMap((f) => (['description', 'decimals', 'latestRoundData'] as const).map((functionName) => ({ chainId, address: f.address, abi: aggregatorAbi, functionName }))),
      ...parsed.vaults.map((v) => ({ chainId, address: v.address, abi: erc20Abi, functionName: 'symbol' as const })),
      // What the oracle actually reads: convertToAssets(sample) on each vault leg.
      ...parsed.vaults.map((v) => ({ chainId, address: v.address, abi: erc4626Abi, functionName: 'convertToAssets' as const, args: [v.sample] as const })),
      ...parsed.vaults.map((v) => ({ chainId, address: v.address, abi: erc20Abi, functionName: 'decimals' as const })),
      ...parsed.vaults.map((v) => ({ chainId, address: v.address, abi: erc4626Abi, functionName: 'asset' as const })),
    ] : [],
    query: { enabled: parsed?.kind === 'chainlink-v2', refetchInterval: 60_000 },
  })

  const detail = useMemo<OracleDetail | undefined>(() => {
    if (!parsed || parsed.kind === 'custom') return parsed
    const reads = feedReads.data
    const feeds = parsed.feeds.map((feed, i): OracleFeed => {
      const round = reads?.[i * 3 + 2]?.status === 'success' ? (reads[i * 3 + 2]!.result as readonly bigint[]) : undefined
      return {
        ...feed,
        description: reads?.[i * 3]?.status === 'success' ? String(reads[i * 3]!.result) : undefined,
        decimals: reads?.[i * 3 + 1]?.status === 'success' ? Number(reads[i * 3 + 1]!.result) : undefined,
        answer: round?.[1],
        updatedAt: round ? Number(round[3]) : undefined,
      }
    })
    const offset = parsed.feeds.length * 3
    const n = parsed.vaults.length
    const vaults = parsed.vaults.map((vault, i): OracleVault => ({
      ...vault,
      symbol: reads?.[offset + i]?.status === 'success' ? String(reads[offset + i]!.result) : undefined,
      converted: reads?.[offset + n + i]?.status === 'success' ? (reads[offset + n + i]!.result as bigint) : undefined,
      decimals: reads?.[offset + 2 * n + i]?.status === 'success' ? Number(reads[offset + 2 * n + i]!.result) : undefined,
      asset: reads?.[offset + 3 * n + i]?.status === 'success' ? (reads[offset + 3 * n + i]!.result as Address) : undefined,
    }))
    return { kind: 'chainlink-v2', feeds, vaults, scaleFactor: parsed.scaleFactor }
  }, [parsed, feedReads.data])

  return { detail, isLoading: isFirstLoad(config), error: config.isError || unreadable(config.data) }
}
