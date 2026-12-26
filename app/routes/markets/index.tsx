import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useChainId } from 'wagmi'
import { Apy, chainName, PageHeader, TokenPair, Utilization } from '@/components/data/display'
import { columnsFor, DataTable, type Columns } from '@/components/data/DataTable'
import { AssetSelect, ListToolbar, SearchInput, sizeThresholds, SizeToggle, type SizeThreshold } from '@/components/filters/ListToolbar'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { fmt } from '@/lib/format'
import { useMarketRows, type MarketRow } from '@/lib/morpho-api/rows'

const col = columnsFor<MarketRow>()

const columns: Columns<MarketRow> = [
  col.accessor((row) => `${row.collateral?.symbol ?? ''}/${row.loan?.symbol ?? ''}`, {
    id: 'market',
    header: 'Market',
    sortFn: 'text',
    cell: ({ row }) => <TokenPair collateral={row.original.collateral} loan={row.original.loan} sub={<span className="font-mono">{row.original.id.slice(0, 10)}</span>} />,
  }),
  col.accessor((row) => Number(row.lltv), {
    id: 'lltv', header: 'LLTV', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => fmt.wadPct(row.original.lltv, 1),
  }),
  col.accessor((row) => row.supplyUsd ?? -1, {
    id: 'supply', header: 'Total supply', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <AmountCell usd={row.original.supplyUsd} amount={fmt.amount(row.original.market?.totalSupplyAssets, row.original.loan?.decimals)} symbol={row.original.loan?.symbol} />,
  }),
  col.accessor((row) => row.borrowUsd ?? -1, {
    id: 'borrow', header: 'Total borrow', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <AmountCell usd={row.original.borrowUsd} amount={fmt.amount(row.original.market?.totalBorrowAssets, row.original.loan?.decimals)} symbol={row.original.loan?.symbol} />,
  }),
  col.accessor((row) => row.liquidityUsd ?? -1, {
    id: 'liquidity', header: 'Liquidity', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <AmountCell usd={row.original.liquidityUsd} amount={fmt.amount(row.original.market?.liquidity, row.original.loan?.decimals)} symbol={row.original.loan?.symbol} />,
  }),
  col.accessor((row) => Number(row.utilization ?? -1n), {
    id: 'utilization', header: 'Utilization', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <Utilization value={row.original.utilization} />,
  }),
  col.accessor((row) => row.supplyApy ?? -1, {
    id: 'supplyApy', header: 'Supply APY', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <Apy value={row.original.supplyApy} className="text-success" />,
  }),
  col.accessor((row) => row.borrowApy ?? -1, {
    id: 'borrowApy', header: 'Borrow APY', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <Apy value={row.original.borrowApy} />,
  }),
]

export function AmountCell({ usd, amount, symbol }: { usd: number | null; amount: string; symbol?: string | null }) {
  return (
    <span className="block leading-tight">
      <span className="block text-foreground">{fmt.usd(usd)}</span>
      <span className="block text-[11px] text-muted-foreground">{amount} {symbol}</span>
    </span>
  )
}

export function Markets() {
  const chainId = useChainId()
  const navigate = useNavigate()
  const { rows, isLoading, error } = useMarketRows(chainId)
  const [search, setSearch] = useState('')
  const [loanAsset, setLoanAsset] = useState('all')
  const [size, setSize] = useState<SizeThreshold>('100k')

  const loanOptions = useMemo(() => {
    const seen = new Map<string, string>()
    rows.forEach((row) => row.loan && seen.set(row.api.loan_token, row.loan.symbol ?? row.api.loan_token))
    return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
  }, [rows])

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    return rows.filter((row) =>
      (loanAsset === 'all' || row.api.loan_token === loanAsset) &&
      (row.supplyUsd == null || row.supplyUsd >= sizeThresholds[size]) &&
      (!query || [row.collateral?.symbol, row.loan?.symbol, row.id].some((v) => v?.toLowerCase().includes(query))))
  }, [rows, search, loanAsset, size])

  return (
    <div className="space-y-4">
      <PageHeader title="Markets" description={`Morpho Blue markets listed on ${chainName(chainId)}. Supply, borrow and manage collateral directly.`} />
      {error && <Alert variant="destructive"><AlertDescription>Could not load markets: {String(error.message)}</AlertDescription></Alert>}
      <ListToolbar status={isLoading ? 'Loading…' : `${filtered.length} markets`}>
        <SearchInput value={search} onChange={setSearch} placeholder="Search symbol or market id" />
        <AssetSelect value={loanAsset} onChange={setLoanAsset} options={loanOptions} label="All loan assets" />
        <SizeToggle value={size} onChange={setSize} />
      </ListToolbar>
      <DataTable
        columns={columns}
        data={filtered}
        loading={isLoading}
        initialSorting={[{ id: 'supply', desc: true }]}
        empty={size !== 'all' && rows.length > 0 ? (
          <span className="inline-flex flex-col items-center gap-2">
            <span>No markets above the size filter{rows.length ? ` (${rows.length} on this chain)` : ''}.</span>
            <Button size="sm" variant="outline" onClick={() => setSize('all')}>Show all markets</Button>
          </span>
        ) : 'No markets on this chain.'}
        resetKey={`${search}|${loanAsset}|${size}|${chainId}`}
        rowKey={(row) => row.id}
        onRowClick={(row) => navigate(`/markets/${row.chainId}/${row.id}`)}
      />
    </div>
  )
}
