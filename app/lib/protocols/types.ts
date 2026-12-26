import type { Rewards } from '@/lib/merkl/hooks'
import type { RowData } from '@/lib/morpho-api/rows'

export type ProtocolId = 'morpho' | 'aave' | 'spark' | 'lista' | 'fluid' | 'euler'

export const protocols: Record<ProtocolId, { name: string; color: string; site: string }> = {
  morpho: { name: 'Morpho', color: '#2470ff', site: 'https://app.morpho.org' },
  aave: { name: 'Aave', color: '#9896ff', site: 'https://app.aave.com' },
  spark: { name: 'Spark', color: '#f6a03b', site: 'https://app.spark.fi' },
  lista: { name: 'Lista', color: '#f0b90b', site: 'https://lista.org' },
  fluid: { name: 'Fluid', color: '#3f75ff', site: 'https://fluid.io' },
  euler: { name: 'Euler', color: '#e04f39', site: 'https://app.euler.finance' },
}
export const protocolIds = Object.keys(protocols) as ProtocolId[]

export type TokenRef = { address: string; symbol: string | null; decimals: number; logo?: string }

/**
 * One borrow-side row in the unified Markets table.
 * - `isolated`: one collateral → one loan asset with its own liquidation LTV (Morpho, Lista, Fluid T1, Euler pairs).
 * - `pool`: one reserve of a shared pool (Aave, SparkLend): any enabled collateral backs it, health is per account.
 */
export type LendingRow = {
  protocol: ProtocolId
  chainId: number
  /** Unique across protocols and chains. */
  key: string
  /** In-app detail route. */
  href: string
  kind: 'isolated' | 'pool'
  /** Sub-venue: "Aave Core", "Lido", Euler vault name… */
  venue?: string
  /** Short protocol-native id shown under the pair (market id prefix, reserve symbol…). */
  idLabel: string
  loan?: TokenRef
  collateral?: TokenRef
  /** Liquidation LTV (ratio) for isolated rows; for pool rows the reserve's own liquidation threshold as collateral. */
  lltv?: number
  lltvWad?: bigint
  /** Max LTV when this reserve is used as collateral (pool rows). */
  maxLtv?: number
  supplyAssets?: bigint
  borrowAssets?: bigint
  liquidityAssets?: bigint
  supplyUsd: number | null
  borrowUsd: number | null
  liquidityUsd: number | null
  /** Ratio 0–1. */
  utilization?: number
  supplyApy?: number
  borrowApy?: number
  supplyRewards?: Rewards
  borrowRewards?: Rewards
  /** Not accepting new supply / borrow (frozen, paused, capped…), shown as a badge. */
  flags?: string[]
  pool?: import('viem').Address
  aave?: import('./aave').AaveReserve
  lista?: import('./lista').ListaParams
  fluid?: import('./fluid').FluidVault
  data: RowData
}

/** What each protocol adapter returns for the borrow side. */
export type ProtocolRows = {
  protocol: ProtocolId
  rows: LendingRow[]
  isLoading: boolean
  settling: boolean
  error: Error | null
  /** Per-chain rows whose data is missing after loading settled. */
  incomplete: { chainId: number; rows: number }[]
  retry: (chainIds: number[]) => void
}
