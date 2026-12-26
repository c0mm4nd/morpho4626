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

async function fetchPrices(queryClient: QueryClient, chainId: number, addresses: Address[]) {
  const unique = [...new Set(addresses.map((a) => a.toLowerCase() as Address))]
  const values = await Promise.all(unique.map((address) => queryClient.fetchQuery({
    queryKey: ['morpho-api', 'price', chainId, address],
    queryFn: ({ signal }) => fetchTokenPrice(chainId, address, signal).catch(() => null),
    staleTime: 5 * 60_000,
  })))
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
    return [{
      chainId, marketId: api.market_id, position, loan, collateral,
      supplyUsd: toUsd(position.supplyAssets, loan?.decimals, loanPrice),
      borrowUsd: toUsd(position.borrowAssets, loan?.decimals, loanPrice),
      collateralUsd: toUsd(position.collateral, collateral?.decimals, prices.get(api.collateral_token.toLowerCase())),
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
    Promise.all(positions.map((p) => fetchVaultApy(p.version, chainId, p.vault_address).catch(() => null))),
  ])
  return positions.map<VaultPositionRow>((p, i) => {
    const asset = assets[i] ? tokens.get(assets[i]!.toLowerCase()) : undefined
    const listing = listed.find((v) => v.address.toLowerCase() === p.vault_address.toLowerCase())
    return {
      chainId, vault: p.vault_address, version: p.version,
      name: listing?.name ?? (meta[i * 2]?.status === 'success' ? String(meta[i * 2]!.result) : p.vault_address),
      asset, assets: p.assets,
      usd: toUsd(p.assets, asset?.decimals, assets[i] ? prices.get(assets[i]!.toLowerCase()) : undefined),
      apy: apys[i] ?? null,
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
      return (await Promise.all([...groups].map(([chainId, list]) => loadMarketPositions(config, queryClient, chainId, list)))).flat()
    },
  })
  const vaultRows = useQuery({
    queryKey: ['dashboard', 'vaults', user, vaults.dataUpdatedAt],
    enabled: !!vaults.data,
    queryFn: async () => {
      const groups = groupByChain((vaults.data ?? []).filter((p) => p.shares > 0n))
      return (await Promise.all([...groups].map(([chainId, list]) => loadVaultPositions(config, queryClient, chainId, list)))).flat()
    },
  })

  const marketList = markets.data ?? []
  const vaultList = vaultRows.data ?? []
  const sum = (values: (number | null)[]) => values.reduce<number>((acc, v) => acc + (v ?? 0), 0)
  const borrowing = marketList.filter((row) => row.position.borrowShares > 0n)
  const lowestHf = borrowing.reduce<bigint | undefined>((min, row) => {
    const hf = row.position.healthFactor
    return hf != null && (min == null || hf < min) ? hf : min
  }, undefined)
  const vaultUsd = sum(vaultList.map((v) => v.usd))
  const supplyUsd = sum(marketList.map((m) => m.supplyUsd))
  const collateralUsd = sum(marketList.map((m) => m.collateralUsd))
  const borrowUsd = sum(marketList.map((m) => m.borrowUsd))
  const earning = vaultList.map((v) => ({ usd: v.usd ?? 0, apy: v.apy ?? 0 }))
    .concat(marketList.map((m) => ({ usd: m.supplyUsd ?? 0, apy: m.position.market.supplyApy })))
  const earningUsd = sum(earning.map((e) => e.usd))

  return {
    markets: marketList,
    vaults: vaultList,
    isLoading: blue.isLoading || vaults.isLoading || markets.isLoading || vaultRows.isLoading,
    error: blue.error ?? vaults.error ?? markets.error ?? vaultRows.error,
    summary: {
      netUsd: vaultUsd + supplyUsd + collateralUsd - borrowUsd,
      earningUsd,
      avgEarnApy: earningUsd > 0 ? earning.reduce((acc, e) => acc + e.usd * e.apy, 0) / earningUsd : null,
      collateralUsd,
      borrowUsd,
      lowestHf,
      lowestHfValue: lowestHf != null ? Number(formatUnits(lowestHf, 18)) : null,
    },
  }
}
