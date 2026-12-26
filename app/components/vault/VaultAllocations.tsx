import type { Market, MarketId } from '@morpho-org/blue-sdk'
import { borrowApyOf, supplyApyOf } from '@/lib/blue/accrual'
import { isFirstLoad } from '@/lib/query'
import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import { zeroAddress, type Address } from 'viem'
import { Apy, TokenLabel, TokenPair, Utilization } from '@/components/data/display'
import { columnsFor, DataTable, type Columns } from '@/components/data/DataTable'
import { fmt, toUsd } from '@/lib/format'
import { lookup, useMarketsById, useVaultAllocations } from '@/lib/morpho-api/hooks'
import { useOnchainMarkets, useOnchainTokens, type TokenMeta } from '@/lib/morpho-api/onchain'
import type { ApiMarket, VaultVersion } from '@/lib/morpho-api/rest'

type Row = {
  id: string
  api?: ApiMarket
  market?: Market
  /** False when the Adaptive Curve rate could not be read: APY unknown, not 0. */
  rateKnown: boolean
  loan?: TokenMeta
  collateral?: TokenMeta
  assets: bigint
  cap: bigint | null
  share: number
  usd: number | null
}

const col = columnsFor<Row>()

export function VaultAllocations({ chainId, vault, version, total, decimals, price }: {
  chainId: number
  vault: Address
  version?: VaultVersion
  total?: bigint
  decimals?: number
  price?: number
}) {
  const navigate = useNavigate()
  const allocations = useVaultAllocations(version, chainId, vault)
  const ids = allocations.data?.map((a) => a.marketId) ?? []
  const markets = useMarketsById(chainId, ids)
  const states = useOnchainMarkets(chainId, markets.data)
  const tokens = useOnchainTokens(chainId, markets.data?.flatMap((m) => [m.loan_token, m.collateral_token]) ?? [])

  const rows = useMemo<Row[]>(() => (allocations.data ?? []).map((allocation) => {
    const api = markets.data?.find((m) => m.market_id.toLowerCase() === allocation.marketId.toLowerCase())
    return {
      id: allocation.marketId,
      api,
      market: states.byId.get(allocation.marketId as MarketId),
      rateKnown: !states.rateMissing.has(allocation.marketId.toLowerCase()),
      loan: lookup(tokens, api?.loan_token),
      collateral: api && api.collateral_token !== zeroAddress ? lookup(tokens, api.collateral_token) : undefined,
      assets: allocation.supplyAssets,
      cap: allocation.supplyCap,
      share: total ? Number((allocation.supplyAssets * 10_000n) / total) / 10_000 : 0,
      usd: toUsd(allocation.supplyAssets, decimals, price),
    }
  }).filter((row) => row.assets > 0n || (row.cap ?? 0n) > 0n), [allocations.data, markets.data, states.byId, states.rateMissing, tokens, total, decimals, price])

  const columns: Columns<Row> = [
    col.accessor((row) => row.collateral?.symbol ?? 'Idle', {
      id: 'market', header: 'Market', sortFn: 'text',
      cell: ({ row }) => row.original.collateral
        ? <TokenPair collateral={row.original.collateral} loan={row.original.loan} sub={row.original.api ? `LLTV ${fmt.wadPct(row.original.api.lltv_wad, 1)}` : undefined} />
        : <TokenLabel token={row.original.loan} sub="Idle market" />,
    }),
    col.accessor((row) => Number(row.assets), {
      id: 'allocation', header: 'Allocation', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
      cell: ({ row }) => (
        <span className="block leading-tight">
          <span className="block">{fmt.usd(row.original.usd)}</span>
          <span className="block text-[11px] text-muted-foreground">{fmt.amount(row.original.assets, decimals)}</span>
        </span>
      ),
    }),
    col.accessor('share', {
      header: 'Share', sortFn: 'basic', meta: { align: 'right' },
      cell: ({ row }) => (
        <span className="inline-flex items-center justify-end gap-2">
          <span className="num w-12 text-right">{fmt.pct(row.original.share, 1)}</span>
          <span className="h-1 w-16 overflow-hidden rounded-full bg-muted">
            <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, row.original.share * 100)}%` }} />
          </span>
        </span>
      ),
    }),
    col.accessor((row) => Number(row.cap ?? 0n), {
      id: 'cap', header: 'Supply cap', sortFn: 'basic', meta: { align: 'right' },
      cell: ({ row }) => row.original.cap == null ? '—' : row.original.cap > 10n ** 40n ? '∞' : fmt.amount(row.original.cap, decimals),
    }),
    col.accessor((row) => Number(row.market?.utilization ?? 0n), {
      id: 'utilization', header: 'Utilization', sortFn: 'basic', meta: { align: 'right' },
      cell: ({ row }) => <Utilization value={row.original.market?.utilization} />,
    }),
    col.accessor((row) => (row.rateKnown ? (row.market ? supplyApyOf(row.market) : 0) : -1), {
      id: 'apy', header: 'Supply APY', sortFn: 'basic', meta: { align: 'right' },
      cell: ({ row }) => <Apy value={row.original.rateKnown ? row.original.market && supplyApyOf(row.original.market) : undefined} className="text-success" />,
    }),
  ]

  return (
    <DataTable
      columns={columns}
      data={rows}
      loading={isFirstLoad(allocations) || isFirstLoad(markets)}
      initialSorting={[{ id: 'allocation', desc: true }]}
      pageSize={12}
      rowKey={(row) => row.id}
      empty={allocations.isError || markets.isError ? 'Could not load allocations; retry later.' : version ? 'No market allocations.' : 'Allocations are only indexed for listed vaults.'}
      onRowClick={(row) => row.collateral && navigate(`/markets/${chainId}/${row.id}`)}
    />
  )
}
