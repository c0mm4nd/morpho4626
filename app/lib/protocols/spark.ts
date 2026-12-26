import { useMemo } from 'react'
import { formatUnits, parseAbi, type Address } from 'viem'
import { useChainReads, useOnchainTokensMulti } from '@/lib/morpho-api/onchain'
import type { LendingRow, ProtocolRows } from './types'

/**
 * SparkLend (Aave v3 fork). Only contracts returned on-chain by the official PoolAddressesProvider are used
 * (verified: getPool / getPoolDataProvider / getPriceOracle on 0x02C3…93eE).
 */
export const SPARKLEND: Record<number, { provider: Address; pool: Address; dataProvider: Address; oracle: Address }> = {
  1: {
    provider: '0x02C3eA4e34C0cBd694D2adFa2c690EECbC1793eE',
    pool: '0xC13e21B648A5Ee794902342038FF3aDAB66BE987',
    dataProvider: '0xFc21d6d146E6086B8359705C8b28512a983db0cb',
    oracle: '0x8105f69D9C41644c6A0803fDA7D03Aa70996cFD9',
  },
}

export const sparkPoolAbi = parseAbi(['function getReservesList() view returns (address[])'])
export const aaveDataProviderAbi = parseAbi([
  'function getReserveData(address asset) view returns (uint256 unbacked, uint256 accruedToTreasuryScaled, uint256 totalAToken, uint256 totalStableDebt, uint256 totalVariableDebt, uint256 liquidityRate, uint256 variableBorrowRate, uint256 stableBorrowRate, uint256 averageStableBorrowRate, uint256 liquidityIndex, uint256 variableBorrowIndex, uint40 lastUpdateTimestamp)',
  'function getReserveConfigurationData(address asset) view returns (uint256 decimals, uint256 ltv, uint256 liquidationThreshold, uint256 liquidationBonus, uint256 reserveFactor, bool usageAsCollateralEnabled, bool borrowingEnabled, bool stableBorrowRateEnabled, bool isActive, bool isFrozen)',
  'function getReserveCaps(address asset) view returns (uint256 borrowCap, uint256 supplyCap)',
  'function getPaused(address asset) view returns (bool)',
])
export const aaveOracleAbi = parseAbi([
  'function getAssetPrice(address asset) view returns (uint256)',
  'function BASE_CURRENCY_UNIT() view returns (uint256)',
])

const RAY = 10n ** 27n
const SECONDS_PER_YEAR = 31_536_000
/** Aave convention: APY = (1 + rate / secondsPerYear)^secondsPerYear − 1, with `rate` the per-year ray rate. */
export const rayRateToApy = (rate: bigint) => (1 + Number(formatUnits(rate, 27)) / SECONDS_PER_YEAR) ** SECONDS_PER_YEAR - 1

const minute = 60_000

/** SparkLend reserves as unified pool rows (Ethereum). */
export function useSparkLendingRows(chainIds: number[]): ProtocolRows {
  const deployments = useMemo(() => chainIds.filter((id) => SPARKLEND[id]).map((id) => ({ chainId: id, ...SPARKLEND[id]! })), [chainIds])
  const lists = useChainReads('spark-reserves', useMemo(
    () => deployments.map((d) => ({ chainId: d.chainId, address: d.pool, abi: sparkPoolAbi, functionName: 'getReservesList' })),
    [deployments],
  ), 10 * minute)
  const reserves = useMemo(() => deployments.flatMap((d, i) => {
    const result = lists.data[i]
    return result?.status === 'success' ? (result.result as Address[]).map((asset) => ({ ...d, asset })) : []
  }), [deployments, lists.data])

  const calls = useMemo(() => reserves.flatMap((r) => [
    { chainId: r.chainId, address: r.dataProvider, abi: aaveDataProviderAbi, functionName: 'getReserveData', args: [r.asset] },
    { chainId: r.chainId, address: r.dataProvider, abi: aaveDataProviderAbi, functionName: 'getReserveConfigurationData', args: [r.asset] },
    { chainId: r.chainId, address: r.dataProvider, abi: aaveDataProviderAbi, functionName: 'getReserveCaps', args: [r.asset] },
    { chainId: r.chainId, address: r.dataProvider, abi: aaveDataProviderAbi, functionName: 'getPaused', args: [r.asset], optional: true },
    { chainId: r.chainId, address: r.oracle, abi: aaveOracleAbi, functionName: 'getAssetPrice', args: [r.asset] },
  ]), [reserves])
  const reads = useChainReads('spark-reserve-data', calls, minute)
  const tokens = useOnchainTokensMulti(reserves.map((r) => ({ chainId: r.chainId, address: r.asset })))

  const rows = useMemo<LendingRow[]>(() => reserves.map((r, i) => {
    const data = reads.data[i * 5]
    const config = reads.data[i * 5 + 1]
    const caps = reads.data[i * 5 + 2]
    const paused = reads.data[i * 5 + 3]
    const price = reads.data[i * 5 + 4]
    const token = tokens.get(`${r.chainId}:${r.asset.toLowerCase()}`)
    const base: LendingRow = {
      protocol: 'spark',
      chainId: r.chainId,
      key: `spark:${r.chainId}:${r.pool.toLowerCase()}:${r.asset.toLowerCase()}`,
      href: `/lend/spark/${r.chainId}/${r.pool}/${r.asset}`,
      kind: 'pool',
      venue: 'SparkLend',
      idLabel: 'SparkLend pool',
      loan: token ? { address: r.asset, symbol: token.symbol ?? null, decimals: token.decimals, logo: token.logo_uri ?? undefined } : undefined,
      supplyUsd: null,
      borrowUsd: null,
      liquidityUsd: null,
      data: reads.pendingChains.includes(r.chainId) || tokens.pendingChains.includes(r.chainId) ? 'loading' : 'missing',
    }
    if (data?.status !== 'success' || config?.status !== 'success' || !token) return base
    const [, , totalAToken, totalStableDebt, totalVariableDebt, liquidityRate, variableBorrowRate] = data.result as readonly bigint[]
    const [, ltv, liquidationThreshold, , , usageAsCollateral, borrowingEnabled, , isActive, isFrozen] = config.result as readonly [bigint, bigint, bigint, bigint, bigint, boolean, boolean, boolean, boolean, boolean]
    const supplied = totalAToken!
    const borrowed = totalStableDebt! + totalVariableDebt!
    const liquidity = supplied > borrowed ? supplied - borrowed : 0n
    // Aave oracle prices are in USD with 8 decimals (BASE_CURRENCY_UNIT = 1e8) on SparkLend Ethereum.
    const usd = (amount: bigint) => (price?.status === 'success' ? Number(formatUnits(amount, token.decimals)) * Number(formatUnits(price.result as bigint, 8)) : null)
    const [borrowCap, supplyCap] = caps?.status === 'success' ? (caps.result as readonly bigint[]) : []
    const capReached = (cap: bigint | undefined, amount: bigint) => !!cap && cap > 0n && amount >= cap * 10n ** BigInt(token.decimals)
    return {
      ...base,
      maxLtv: usageAsCollateral ? Number(ltv) / 10_000 : undefined,
      lltv: usageAsCollateral ? Number(liquidationThreshold) / 10_000 : undefined,
      supplyAssets: supplied,
      borrowAssets: borrowed,
      liquidityAssets: liquidity,
      supplyUsd: usd(supplied),
      borrowUsd: usd(borrowed),
      liquidityUsd: usd(liquidity),
      utilization: supplied > 0n ? Number((borrowed * 1_000_000n) / supplied) / 1_000_000 : 0,
      supplyApy: rayRateToApy(liquidityRate!),
      borrowApy: borrowingEnabled ? rayRateToApy(variableBorrowRate!) : undefined,
      flags: [
        !isActive && 'Inactive',
        paused?.status === 'success' && paused.result === true && 'Paused',
        isFrozen && 'Frozen',
        !borrowingEnabled && 'Borrowing disabled',
        capReached(supplyCap, supplied) && 'Supply cap reached',
        capReached(borrowCap, borrowed) && 'Borrow cap reached',
      ].filter(Boolean) as string[],
      data: caps?.status === 'success' && price?.status === 'success' ? 'ready' : 'missing',
    }
  }), [reserves, reads.data, reads.pendingChains, tokens])

  return {
    protocol: 'spark',
    rows,
    isLoading: lists.isLoading,
    settling: rows.some((r) => r.data === 'loading'),
    error: lists.failedChains.length && lists.failedChains.length === deployments.length ? new Error('SparkLend reads failed') : null,
    incomplete: deployments.filter((d, i) => lists.failedChains.includes(d.chainId) || lists.data[i]?.status === 'failure'
      || rows.some((r) => r.chainId === d.chainId && (r.data === 'missing' || r.data === 'ready' && r.supplyUsd == null)))
      .map(({ chainId }) => ({ chainId, rows: 0 })),
    retry: (ids) => {
      lists.retry(ids)
      reads.retry(ids)
      tokens.refetch(ids)
    },
  }
}

export { RAY }
