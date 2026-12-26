import { useMemo } from 'react'
import { formatUnits } from 'viem'
import { useMarketRows, type MarketRow } from '@/lib/morpho-api/rows'
import { chainKey } from '@/lib/morpho-api/onchain'
import type { LendingRow, ProtocolRows, TokenRef } from './types'

const token = (meta: MarketRow['loan'], address: string): TokenRef | undefined =>
  meta ? { address, symbol: meta.symbol ?? null, decimals: meta.decimals, logo: meta.logo_uri ?? undefined } : undefined

export function morphoToLendingRow(row: MarketRow): LendingRow {
  return {
    protocol: 'morpho',
    chainId: row.chainId,
    key: `morpho:${chainKey(row.chainId, row.id)}`,
    href: `/markets/${row.chainId}/${row.id}`,
    kind: 'isolated',
    idLabel: row.id.slice(0, 10),
    loan: token(row.loan, row.api.loan_token),
    collateral: token(row.collateral, row.api.collateral_token),
    lltvWad: row.lltv,
    lltv: Number(formatUnits(row.lltv, 18)),
    supplyAssets: row.market?.totalSupplyAssets,
    borrowAssets: row.market?.totalBorrowAssets,
    liquidityAssets: row.market?.liquidity,
    supplyUsd: row.supplyUsd,
    borrowUsd: row.borrowUsd,
    liquidityUsd: row.liquidityUsd,
    utilization: row.utilization == null ? undefined : Number(formatUnits(row.utilization, 18)),
    supplyApy: row.supplyApy,
    borrowApy: row.borrowApy,
    supplyRewards: row.supplyRewards,
    borrowRewards: row.borrowRewards,
    data: row.data,
  }
}

/** Morpho Blue listed markets as unified rows (the Morpho data layer is unchanged). */
export function useMorphoLendingRows(chainIds: number[]): ProtocolRows & { rewardsError: boolean; rewardsPartial: boolean; listingIncomplete: boolean } {
  const result = useMarketRows(chainIds)
  const rows = useMemo(() => result.rows.map(morphoToLendingRow), [result.rows])
  return {
    protocol: 'morpho',
    rows,
    isLoading: result.isLoading,
    settling: result.settling,
    error: result.error,
    listingIncomplete: result.listingIncomplete,
    incomplete: result.incomplete,
    retry: result.retry,
    rewardsError: result.rewardsError,
    rewardsPartial: result.rewardsPartial,
  }
}
