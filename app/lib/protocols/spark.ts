import { useMemo } from 'react'
import { erc20Abi, formatUnits, parseAbi, type Address } from 'viem'
import { useChainReads, useOnchainTokensMulti } from '@/lib/morpho-api/onchain'
import type { LendingRow, ProtocolRows } from './types'

/**
 * SparkLend (Aave v3 fork). Only contracts returned on-chain by the official PoolAddressesProvider are used
 * (verified: getPool / getPoolDataProvider / getPriceOracle on 0x02C3…93eE).
 */
export const SPARKLEND: Record<number, { provider: Address; pool: Address; dataProvider: Address; oracle: Address }> = {
  // https://github.com/sparkdotfi/spark-address-registry/blob/master/src/Gnosis.sol
  // Confirmed all three getters on POOL_ADDRESSES_PROVIDER and nine reserves on POOL.
  100: {
    provider: '0xA98DaCB3fC964A6A0d2ce3B77294241585EAbA6d',
    pool: '0x2Dae5307c5E3FD1CF5A72Cb6F698f915860607e0',
    dataProvider: '0x2a002054A06546bB5a264D57A81347e23Af91D18',
    oracle: '0x8105f69D9C41644c6A0803fDA7D03Aa70996cFD9',
  },
  1: {
    provider: '0x02C3eA4e34C0cBd694D2adFa2c690EECbC1793eE',
    pool: '0xC13e21B648A5Ee794902342038FF3aDAB66BE987',
    dataProvider: '0xFc21d6d146E6086B8359705C8b28512a983db0cb',
    oracle: '0x8105f69D9C41644c6A0803fDA7D03Aa70996cFD9',
  },
}

export const sparkPoolAbi = parseAbi([
  'function getReservesList() view returns (address[])',
  // Static ReserveData prefix through aTokenAddress (Pool, not PoolDataProvider).
  'function getReserveData(address) view returns (uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address)',
])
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

// DefaultReserveInterestRateStrategy uses underlying.balanceOf(aToken) and both debt types.
// https://github.com/aave/aave-v3-core/blob/master/contracts/protocol/pool/DefaultReserveInterestRateStrategy.sol
export function sparkLiquidity(cash: bigint | undefined, debt: bigint) {
  return {
    liquidityAssets: cash,
    utilization: cash == null ? undefined : debt === 0n ? 0 : Number(debt) / Number(cash + debt),
  }
}

export function sparkFlags(paused: boolean | undefined, configuration: bigint) {
  // Aave V3 ReserveConfiguration: isolation borrowing bit 61, 40-bit debt ceiling at bit 212.
  return [
    paused == null ? 'Pause status unknown' : paused && 'Paused',
    ((configuration >> 212n) & ((1n << 40n) - 1n)) !== 0n && 'Isolated collateral',
    (configuration & (1n << 61n)) !== 0n && 'Borrowable in isolation',
  ].filter(Boolean) as string[]
}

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

  const poolData = useChainReads('spark-atokens', useMemo(() => reserves.map((r) =>
    ({ chainId: r.chainId, address: r.pool, abi: sparkPoolAbi, functionName: 'getReserveData', args: [r.asset] })), [reserves]), minute)
  const resolved = useMemo(() => reserves.flatMap((r, i) => {
    const read = poolData.data[i]
    if (read?.status !== 'success') return []
    const [configuration, , , , , , , , aToken] = read.result as [bigint, bigint, bigint, bigint, bigint, bigint, number, number, Address]
    return aToken ? [{ ...r, configuration, aToken }] : []
  }), [reserves, poolData.data])
  const calls = useMemo(() => resolved.flatMap((r) => [
    { chainId: r.chainId, address: r.dataProvider, abi: aaveDataProviderAbi, functionName: 'getReserveData', args: [r.asset] },
    { chainId: r.chainId, address: r.dataProvider, abi: aaveDataProviderAbi, functionName: 'getReserveConfigurationData', args: [r.asset] },
    { chainId: r.chainId, address: r.dataProvider, abi: aaveDataProviderAbi, functionName: 'getReserveCaps', args: [r.asset] },
    { chainId: r.chainId, address: r.dataProvider, abi: aaveDataProviderAbi, functionName: 'getPaused', args: [r.asset] },
    { chainId: r.chainId, address: r.oracle, abi: aaveOracleAbi, functionName: 'getAssetPrice', args: [r.asset] },
    { chainId: r.chainId, address: r.asset, abi: erc20Abi, functionName: 'balanceOf', args: [r.aToken] },
  ]), [resolved])
  const reads = useChainReads('spark-reserve-data', calls, minute, true)
  const tokens = useOnchainTokensMulti(reserves.map((r) => ({ chainId: r.chainId, address: r.asset })))

  const rows = useMemo<LendingRow[]>(() => resolved.map((r, i) => {
    const data = reads.data[i * 6]
    const config = reads.data[i * 6 + 1]
    const caps = reads.data[i * 6 + 2]
    const paused = reads.data[i * 6 + 3]
    const price = reads.data[i * 6 + 4]
    const cash = reads.data[i * 6 + 5]
    const token = tokens.get(`${r.chainId}:${r.asset.toLowerCase()}`)
    const base: LendingRow = {
      protocol: 'spark',
      pool: r.pool,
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
    const [, ltv, liquidationThreshold, , , , borrowingEnabled, , isActive, isFrozen] = config.result as readonly [bigint, bigint, bigint, bigint, bigint, boolean, boolean, boolean, boolean, boolean]
    const supplied = totalAToken!
    const borrowed = totalStableDebt! + totalVariableDebt!
    const liquidity = sparkLiquidity(cash?.status === 'success' ? cash.result as bigint : undefined, borrowed)
    // Aave oracle prices are in USD with 8 decimals (BASE_CURRENCY_UNIT = 1e8) on SparkLend Ethereum.
    const usd = (amount: bigint) => (price?.status === 'success' ? Number(amount) / 10 ** token.decimals * (Number(price.result) / 1e8) : null)
    const [borrowCap, supplyCap] = caps?.status === 'success' ? (caps.result as readonly bigint[]) : []
    const capReached = (cap: bigint | undefined, amount: bigint) => !!cap && cap > 0n && amount >= cap * 10n ** BigInt(token.decimals)
    return {
      ...base,
      maxLtv: Number(ltv) / 10_000,
      lltv: Number(liquidationThreshold) / 10_000,
      supplyAssets: supplied,
      borrowAssets: borrowed,
      ...liquidity,
      supplyUsd: usd(supplied),
      borrowUsd: usd(borrowed),
      liquidityUsd: liquidity.liquidityAssets == null ? null : usd(liquidity.liquidityAssets),
      supplyApy: rayRateToApy(liquidityRate!),
      borrowApy: borrowingEnabled ? rayRateToApy(variableBorrowRate!) : undefined,
      flags: [
        !isActive && 'Inactive',
        ...sparkFlags(paused?.status === 'success' ? paused.result as boolean : undefined, r.configuration),
        isFrozen && 'Frozen',
        !borrowingEnabled && 'Borrowing disabled',
        capReached(supplyCap, supplied) && 'Supply cap reached',
        capReached(borrowCap, borrowed) && 'Borrow cap reached',
      ].filter(Boolean) as string[],
      data: cash?.status === 'success' && paused?.status === 'success' && caps?.status === 'success' && price?.status === 'success' ? 'ready' : 'missing',
    }
  }), [resolved, reads.data, reads.pendingChains, tokens])

  return {
    protocol: 'spark',
    rows,
    isLoading: lists.isLoading || poolData.isLoading,
    settling: rows.some((r) => r.data === 'loading'),
    error: lists.failedChains.length && lists.failedChains.length === deployments.length ? new Error('SparkLend reads failed') : null,
    incomplete: deployments.filter((d, i) => lists.failedChains.includes(d.chainId) || lists.data[i]?.status === 'failure'
      || (!poolData.isLoading && resolved.filter((r) => r.chainId === d.chainId).length !== reserves.filter((r) => r.chainId === d.chainId).length)
      || rows.some((r) => r.chainId === d.chainId && (r.data === 'missing' || r.data === 'ready' && r.supplyUsd == null)))
      .map(({ chainId }) => ({ chainId, rows: 0 })),
    retry: (ids) => {
      lists.retry(ids)
      poolData.retry(ids)
      reads.retry(ids)
      tokens.refetch(ids)
    },
  }
}

export { RAY }
