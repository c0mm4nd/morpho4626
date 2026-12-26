import { AccrualPosition, getChainAddresses, Market, type MarketId } from '@morpho-org/blue-sdk'
import { adaptiveCurveIrmAbi, blueAbi, blueOracleAbi } from '@morpho-org/blue-sdk-viem'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { erc20Abi, formatUnits, zeroAddress, type Address, type Hex } from 'viem'
import { useConfig } from 'wagmi'
import { readContracts } from 'wagmi/actions'
import { toUsd } from '@/lib/format'
import { toMarketParams, useUserPositions } from '@/lib/morpho-api/hooks'
import {
  fetchListedVaults, fetchMarketsById, fetchTokenPrice, fetchVaultApy,
  type ApiBluePosition, type ApiVaultPosition, type VaultVersion,
} from '@/lib/morpho-api/rest'
import type { TokenMeta } from '@/lib/morpho-api/onchain'
import { chains } from '@/lib/wagmi'

export type MarketPositionRow = {
  chainId: number
  marketId: Hex
  position: AccrualPosition
  loan?: TokenMeta
  collateral?: TokenMeta
  supplyUsd: number | null
  borrowUsd: number | null
  collateralUsd: number | null
  /** False when the market uses the Adaptive Curve IRM but `rateAtTarget()` failed: its APYs are unknown, not 0. */
  apyKnown: boolean
  /**
   * LTV / health can be trusted: the oracle price is known and, for a debt, interest could be accrued (an
   * unknown rate leaves the debt un-accrued, which overstates health right at the liquidation line).
   */
  riskKnown: boolean
  /** Every non-zero side (supply, collateral, debt) has a USD value, so the position can enter USD totals. */
  fullyPriced: boolean
  /**
   * Supply/debt include interest up to now. False when the rate is unknown: amounts are as of the market's
   * last on-chain update (debt understated), so they are flagged and kept out of USD totals.
   */
  accrued: boolean
}

export type VaultPositionRow = {
  chainId: number
  vault: Address
  version: VaultVersion
  name: string
  asset?: TokenMeta
  assets: bigint
  usd: number | null
  apy: number | null
  apyFailed: boolean
}

const supported = new Set<number>(chains.map((chain) => chain.id))
const logo = (symbol?: string | null) => (symbol ? `https://cdn.morpho.org/assets/logos/${symbol.toLowerCase()}.svg` : undefined)

type Config = ReturnType<typeof useConfig>

async function fetchTokens(config: Config, chainId: number, addresses: Address[]) {
  const unique = [...new Set(addresses.map((a) => a.toLowerCase() as Address))]
  const results = await readContracts(config, {
    contracts: unique.flatMap((address) => [
      { chainId, address, abi: erc20Abi, functionName: 'symbol' } as const,
      { chainId, address, abi: erc20Abi, functionName: 'decimals' } as const,
    ]),
  })
  const tokens = new Map<string, TokenMeta>()
  unique.forEach((address, i) => {
    const symbol = results[i * 2]?.status === 'success' ? String(results[i * 2]!.result) : null
    const decimals = results[i * 2 + 1]
    if (decimals?.status === 'success') tokens.set(address, { address, symbol, decimals: Number(decimals.result), logo_uri: logo(symbol) })
  })
  return tokens
}

/**
 * Prices through the shared price cache. A failed request must stay an error in that cache (never `null`,
 * which means "this token has no price"), or every list would treat the token as unpriced until reload.
 */
async function fetchPrices(queryClient: QueryClient, chainId: number, addresses: Address[]) {
  const unique = [...new Set(addresses.map((a) => a.toLowerCase() as Address))]
  const values = await Promise.all(unique.map((address) => queryClient.fetchQuery({
    queryKey: ['morpho-api', 'price', chainId, address],
    queryFn: ({ signal }) => fetchTokenPrice(chainId, address, signal),
    staleTime: 5 * 60_000,
    retry: 1,
  }).catch(() => null)))
  return new Map<string, number>(unique.flatMap((address, i) => (values[i] == null ? [] : [[address, values[i]!] as const])))
}

async function loadMarketPositions(config: Config, queryClient: QueryClient, chainId: number, positions: ApiBluePosition[]) {
  const { morpho, adaptiveCurveIrm } = getChainAddresses(chainId)
  const markets = await fetchMarketsById(chainId, positions.map((p) => p.market_id))
  const reads = await readContracts(config, {
    contracts: markets.flatMap((m) => [
      { chainId, address: morpho, abi: blueAbi, functionName: 'market', args: [m.market_id] } as const,
      { chainId, address: adaptiveCurveIrm, abi: adaptiveCurveIrmAbi, functionName: 'rateAtTarget', args: [m.market_id] } as const,
      { chainId, address: m.oracle_address === zeroAddress ? morpho : m.oracle_address, abi: blueOracleAbi, functionName: 'price' } as const,
    ]),
  })
  // Idle markets have no collateral token; never query metadata for the zero address.
  const tokenAddresses = markets.flatMap((m) => [m.loan_token, m.collateral_token]).filter((a) => a !== zeroAddress)
  const [tokens, prices] = await Promise.all([fetchTokens(config, chainId, tokenAddresses), fetchPrices(queryClient, chainId, tokenAddresses)])
  const now = BigInt(Math.floor(Date.now() / 1000))
  return positions.flatMap<MarketPositionRow>((p) => {
    const index = markets.findIndex((m) => m.market_id.toLowerCase() === p.market_id.toLowerCase())
    const api = markets[index]
    const state = reads[index * 3]
    // Unreadable positions are reconciled against the API's list by the caller (counted, risk unknown).
    if (!api || state?.status !== 'success') return []
    const [totalSupplyAssets, totalSupplyShares, totalBorrowAssets, totalBorrowShares, lastUpdate, fee] = state.result as readonly bigint[]
    const rate = reads[index * 3 + 1]
    const price = reads[index * 3 + 2]
    const market = new Market({
      params: toMarketParams(api),
      totalSupplyAssets: totalSupplyAssets!, totalSupplyShares: totalSupplyShares!,
      totalBorrowAssets: totalBorrowAssets!, totalBorrowShares: totalBorrowShares!,
      lastUpdate: lastUpdate!, fee: fee!,
      price: api.oracle_address !== zeroAddress && price?.status === 'success' ? (price.result as bigint) : undefined,
      rateAtTarget: api.irm_address === adaptiveCurveIrm && rate?.status === 'success' ? (rate.result as bigint) : undefined,
    })
    const position = new AccrualPosition({
      user: zeroAddress,
      supplyShares: p.supply_shares, borrowShares: p.borrow_shares, collateral: p.collateral_assets,
    }, market).accrueInterest(now)
    const loan = tokens.get(api.loan_token.toLowerCase())
    const collateral = tokens.get(api.collateral_token.toLowerCase())
    const loanPrice = prices.get(api.loan_token.toLowerCase())
    const supplyUsd = toUsd(position.supplyAssets, loan?.decimals, loanPrice)
    const borrowUsd = toUsd(position.borrowAssets, loan?.decimals, loanPrice)
    const collateralUsd = toUsd(position.collateral, collateral?.decimals, prices.get(api.collateral_token.toLowerCase()))
    const apyKnown = api.irm_address !== adaptiveCurveIrm || rate?.status === 'success'
    return [{
      chainId, marketId: api.market_id, position, loan, collateral, supplyUsd, borrowUsd, collateralUsd, apyKnown,
      riskKnown: position.borrowShares === 0n || (apyKnown && position.healthFactor != null),
      accrued: apyKnown || (position.supplyShares === 0n && position.borrowShares === 0n),
      fullyPriced: (position.supplyAssets === 0n || supplyUsd != null) && (position.collateral === 0n || collateralUsd != null) && (position.borrowAssets === 0n || borrowUsd != null),
    }]
  })
}

async function loadVaultPositions(config: Config, queryClient: QueryClient, chainId: number, positions: ApiVaultPosition[]) {
  const listed = await queryClient.fetchQuery({
    queryKey: ['morpho-api', 'vaults', chainId],
    queryFn: ({ signal }) => fetchListedVaults(chainId, signal),
    staleTime: 10 * 60_000,
  })
  const meta = await readContracts(config, {
    contracts: positions.flatMap((p) => [
      { chainId, address: p.vault_address, abi: erc20Abi, functionName: 'name' } as const,
      { chainId, address: p.vault_address, abi: [{ type: 'function', name: 'asset', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }] as const, functionName: 'asset' } as const,
    ]),
  })
  const assets = positions.map((_, i) => (meta[i * 2 + 1]?.status === 'success' ? (meta[i * 2 + 1]!.result as Address) : undefined))
  const defined = assets.filter((a): a is Address => !!a)
  const [tokens, prices, apys] = await Promise.all([
    fetchTokens(config, chainId, defined),
    fetchPrices(queryClient, chainId, defined),
    Promise.all(positions.map((p) => fetchVaultApy(p.version, chainId, p.vault_address).then((apy) => ({ apy }), () => ({ apy: null, failed: true })))),
  ])
  return positions.map<VaultPositionRow>((p, i) => {
    const asset = assets[i] ? tokens.get(assets[i]!.toLowerCase()) : undefined
    const listing = listed.find((v) => v.address.toLowerCase() === p.vault_address.toLowerCase())
    return {
      chainId, vault: p.vault_address, version: p.version,
      name: listing?.name ?? (meta[i * 2]?.status === 'success' ? String(meta[i * 2]!.result) : p.vault_address),
      asset, assets: p.assets,
      usd: toUsd(p.assets, asset?.decimals, assets[i] ? prices.get(assets[i]!.toLowerCase()) : undefined),
      apy: apys[i]?.apy ?? null,
      apyFailed: 'failed' in (apys[i] ?? {}),
    }
  })
}

function groupByChain<T extends { chain_id: number }>(items: T[]) {
  const groups = new Map<number, T[]>()
  items.filter((item) => supported.has(item.chain_id)).forEach((item) => groups.set(item.chain_id, [...(groups.get(item.chain_id) ?? []), item]))
  return groups
}

/** Cross-chain positions for one account: REST discovers positions, on-chain reads value them. */
export function useDashboard(user: Address | undefined) {
  const config = useConfig()
  const queryClient = useQueryClient()
  const { blue, vaults } = useUserPositions(user)

  const markets = useQuery({
    queryKey: ['dashboard', 'markets', user, blue.dataUpdatedAt],
    enabled: !!blue.data,
    queryFn: async () => {
      const active = (blue.data ?? []).filter((p) => p.supply_shares > 0n || p.borrow_shares > 0n || p.collateral_assets > 0n)
      const groups = groupByChain(active)
      // Chains load independently: one chain's failure (RPC, market metadata) must not blank the others.
      const results = await Promise.allSettled([...groups].map(([chainId, list]) => loadMarketPositions(config, queryClient, chainId, list)))
      if (results.length > 0 && results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason
      return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    },
  })
  const vaultRows = useQuery({
    queryKey: ['dashboard', 'vaults', user, vaults.dataUpdatedAt],
    enabled: !!vaults.data,
    queryFn: async () => {
      const groups = groupByChain((vaults.data ?? []).filter((p) => p.shares > 0n))
      const results = await Promise.allSettled([...groups].map(([chainId, list]) => loadVaultPositions(config, queryClient, chainId, list)))
      if (results.length > 0 && results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason
      return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    },
  })

  const marketList = markets.data ?? []
  const vaultList = vaultRows.data ?? []
  const sum = (values: (number | null)[]) => values.reduce<number>((acc, v) => acc + (v ?? 0), 0)

  // Positions the API reports that we could not value (market metadata or state unreadable, or the whole
  // load failed). They count as positions, and any with debt makes the lowest health unknown.
  const read = new Set(marketList.map((m) => `${m.chainId}:${m.marketId.toLowerCase()}`))
  const unreadable = (blue.data ?? [])
    .filter((p) => supported.has(p.chain_id) && (p.supply_shares > 0n || p.borrow_shares > 0n || p.collateral_assets > 0n))
    .filter((p) => !read.has(`${p.chain_id}:${p.market_id.toLowerCase()}`))
  const marketsSettled = !!blue.data && !markets.isPending
  // Position discovery itself failed: we do not even know what is missing.
  const discoveryFailed = [blue.isError && 'market positions', ...vaults.failedVersions.map((v) => `Vault ${v.toUpperCase()} positions`)].filter(Boolean) as string[]
  const missing = marketsSettled ? unreadable : []
  const readVaults = new Set(vaultList.map((v) => `${v.chainId}:${v.vault.toLowerCase()}`))
  const missingVaults = vaults.data && !vaultRows.isPending
    ? vaults.data.filter((p) => supported.has(p.chain_id) && p.shares > 0n && !readVaults.has(`${p.chain_id}:${p.vault_address.toLowerCase()}`)).length
    : 0

  const borrowing = marketList.filter((row) => row.position.borrowShares > 0n)
  const lowestHf = borrowing.filter((row) => row.riskKnown).reduce<bigint | undefined>((min, row) => {
    const hf = row.position.healthFactor
    return hf != null && (min == null || hf < min) ? hf : min
  }, undefined)
  // USD totals only take positions whose every side is priced: half a position (collateral without its
  // debt, or the reverse) would swing net worth by the whole unpriced side.
  const priced = marketList.filter((m) => m.fullyPriced && m.accrued)
  const vaultUsd = sum(vaultList.map((v) => v.usd))
  const supplyUsd = sum(priced.map((m) => m.supplyUsd))
  const collateralUsd = sum(priced.map((m) => m.collateralUsd))
  const borrowUsd = sum(priced.map((m) => m.borrowUsd))
  // Average APY only over positions whose value and rate are both known; what was left out is reported.
  const earning = vaultList.map((v) => ({ usd: v.usd, apy: v.apy }))
    .concat(priced.filter((m) => m.position.supplyShares > 0n).map((m) => ({ usd: m.supplyUsd, apy: m.apyKnown ? m.position.market.supplyApy : null })))
  const rated = earning.filter((e): e is { usd: number; apy: number } => e.usd != null && e.apy != null)
  const ratedUsd = rated.reduce((acc, e) => acc + e.usd, 0)
  const earningUsd = sum(earning.map((e) => e.usd))

  // Anything that makes a total or the risk summary incomplete, so the page never presents it as final.
  const unaccrued = marketList.filter((m) => !m.accrued).length
  const unaccruedDebt = marketList.filter((m) => !m.accrued && m.position.borrowShares > 0n).length
  const unpricedMarkets = marketList.filter((m) => m.accrued && !m.fullyPriced).length
  const unpriced = vaultList.filter((v) => v.assets > 0n && v.usd == null).length + unpricedMarkets
  const gaps = {
    /** Position lists that could not be fetched: totals and the table may be missing an unknown number. */
    discoveryFailed,
    /** Positions with an unknown rate: amounts not accrued to now, left out of USD totals. */
    unaccrued,
    /** Of those, positions with debt: the shown debt is understated. */
    unaccruedDebt,
    /** Positions found by the API that could not be read on-chain (not shown in the table). */
    missingMarkets: missing.length,
    /** Vault positions found by the API that could not be loaded (left out of the table and totals). */
    missingVaults,
    unpriced,
    apyUnknown: vaultList.filter((v) => v.apyFailed).length + marketList.filter((m) => !m.apyKnown).length,
    /** Borrowing positions whose health cannot be trusted (oracle/rate/state unreadable): the real lowest may be lower. */
    healthUnknown: borrowing.filter((row) => !row.riskKnown).length + missing.filter((p) => p.borrow_shares > 0n).length,
    /** Market positions could not be discovered, so debts may exist that we cannot see at all. */
    debtsUnknown: blue.isError,
  }

  return {
    markets: marketList,
    vaults: vaultList,
    isLoading: blue.isLoading || vaults.isLoading || markets.isLoading || vaultRows.isLoading,
    error: blue.error ?? vaults.error ?? markets.error ?? vaultRows.error,
    gaps,
    summary: {
      netUsd: vaultUsd + supplyUsd + collateralUsd - borrowUsd,
      /** Net worth, collateral and debt leave out unpriced or unread positions. */
      partial: gaps.unpriced > 0 || gaps.unaccrued > 0 || gaps.missingMarkets > 0 || gaps.missingVaults > 0 || discoveryFailed.length > 0,
      /** Collateral and debt are only affected by market positions. */
      marketsPartial: unpricedMarkets > 0 || unaccrued > 0 || gaps.missingMarkets > 0 || blue.isError,
      /** Debt specifically may be understated or missing. */
      debtPartial: unaccruedDebt > 0 || gaps.missingMarkets > 0 || blue.isError
        || marketList.some((m) => m.accrued && m.position.borrowAssets > 0n && m.borrowUsd == null),
      earningUsd,
      avgEarnApy: ratedUsd > 0 ? rated.reduce((acc, e) => acc + e.usd * e.apy, 0) / ratedUsd : null,
      avgApyPartial: rated.length < earning.length,
      collateralUsd,
      borrowUsd,
      lowestHf,
      lowestHfValue: lowestHf != null ? Number(formatUnits(lowestHf, 18)) : null,
    },
  }
}
