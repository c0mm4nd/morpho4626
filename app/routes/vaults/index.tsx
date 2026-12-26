import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { zeroAddress } from 'viem'
import { useChainId } from 'wagmi'
import { Apy, chainName, PageHeader, TokenIcon, TokenLabel, VersionBadge } from '@/components/data/display'
import { columnsFor, DataTable, type Columns } from '@/components/data/DataTable'
import { AssetSelect, ListToolbar, SearchInput, sizeThresholds, SizeToggle, type SizeThreshold } from '@/components/filters/ListToolbar'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { fmt, shortAddress } from '@/lib/format'
import { useVaultRows, type VaultRow } from '@/lib/morpho-api/rows'
import { AmountCell } from '@/routes/markets'

const col = columnsFor<VaultRow>()

const columns: Columns<VaultRow> = [
  col.accessor('name', {
    header: 'Vault', sortFn: 'text',
    cell: ({ row }) => (
      <span className="flex min-w-0 items-center gap-2">
        <TokenIcon token={row.original.assetToken} className="size-6" />
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 font-medium text-foreground">
            <span className="truncate">{row.original.name}</span>
            <VersionBadge version={row.original.version} />
          </span>
          <span className="block font-mono text-[11px] text-muted-foreground">{row.original.symbol} · {shortAddress(row.original.address)}</span>
        </span>
      </span>
    ),
  }),
  col.accessor((row) => row.assetToken?.symbol ?? '', {
    id: 'asset', header: 'Asset', sortFn: 'text',
    cell: ({ row }) => <TokenLabel token={row.original.assetToken} />,
  }),
  col.accessor((row) => row.curatorInfo?.name ?? '', {
    id: 'curator', header: 'Curator', sortFn: 'text',
    cell: ({ row }) => {
      const curator = row.original.curatorInfo
      return curator ? (
        <span className="inline-flex items-center gap-1.5">
          {curator.image_url && <img src={curator.image_url} alt="" className="size-4 rounded-full" />}
          <span>{curator.name}</span>
        </span>
      ) : row.original.curator && row.original.curator !== zeroAddress ? <span className="font-mono text-muted-foreground">{shortAddress(row.original.curator)}</span> : '—'
    },
  }),
  col.accessor((row) => row.tvlUsd ?? -1, {
    id: 'tvl', header: 'Total deposits', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <AmountCell usd={row.original.tvlUsd} amount={fmt.amount(row.original.totalAssets, row.original.assetToken?.decimals)} symbol={row.original.assetToken?.symbol} />,
  }),
  col.accessor((row) => Number(row.performanceFee ?? 0n), {
    id: 'fee', header: 'Perf. fee', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => fmt.wadPct(row.original.performanceFee ?? 0n, 0),
  }),
  col.accessor((row) => row.apy ?? -1, {
    id: 'apy', header: 'APY (24h)', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <Apy value={row.original.apy} className="font-medium text-success" />,
  }),
]

export function Vaults() {
  const chainId = useChainId()
  const navigate = useNavigate()
  const { rows, isLoading, error, partialError, apyLoaded, total } = useVaultRows(chainId)
  const [search, setSearch] = useState('')
  const [asset, setAsset] = useState('all')
  const [version, setVersion] = useState<'all' | 'v1' | 'v2'>('all')
  const [size, setSize] = useState<SizeThreshold>('100k')

  const assetOptions = useMemo(() => {
    const seen = new Map<string, string>()
    rows.forEach((row) => row.assetToken && seen.set(row.asset, row.assetToken.symbol ?? row.asset))
    return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
  }, [rows])

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    return rows.filter((row) =>
      (asset === 'all' || row.asset === asset) &&
      (version === 'all' || row.version === version) &&
      (row.tvlUsd == null || row.tvlUsd >= sizeThresholds[size]) &&
      (!query || [row.name, row.symbol, row.address, row.assetToken?.symbol, row.curatorInfo?.name].some((v) => v?.toLowerCase().includes(query))))
  }, [rows, search, asset, version, size])

  return (
    <div className="space-y-4">
      <PageHeader title="Vaults" description={`Listed MetaMorpho (V1) and Vault V2 on ${chainName(chainId)}. Deposit to earn curated yield.`} />
      {error && <Alert variant="destructive"><AlertDescription>Could not load vaults: {String(error.message)}</AlertDescription></Alert>}
      {!error && partialError && <Alert><AlertDescription>{partialError}</AlertDescription></Alert>}
      <ListToolbar status={isLoading ? 'Loading…' : apyLoaded < total ? `${filtered.length} vaults · APY ${apyLoaded}/${total}` : `${filtered.length} vaults`}>
        <SearchInput value={search} onChange={setSearch} placeholder="Search vault, curator or asset" />
        <AssetSelect value={asset} onChange={setAsset} options={assetOptions} />
        <ToggleGroup type="single" variant="outline" size="sm" value={version} onValueChange={(v) => v && setVersion(v as typeof version)}>
          <ToggleGroupItem value="all" className="h-8 px-2.5 text-xs">All</ToggleGroupItem>
          <ToggleGroupItem value="v1" className="h-8 px-2.5 text-xs">V1</ToggleGroupItem>
          <ToggleGroupItem value="v2" className="h-8 px-2.5 text-xs">V2</ToggleGroupItem>
        </ToggleGroup>
        <SizeToggle value={size} onChange={setSize} />
      </ListToolbar>
      <DataTable
        columns={columns}
        data={filtered}
        loading={isLoading}
        initialSorting={[{ id: 'tvl', desc: true }]}
        empty={size !== 'all' && rows.length > 0 ? (
          <span className="inline-flex flex-col items-center gap-2">
            <span>No vaults above the size filter{rows.length ? ` (${rows.length} on this chain)` : ''}.</span>
            <Button size="sm" variant="outline" onClick={() => setSize('all')}>Show all vaults</Button>
          </span>
        ) : 'No vaults on this chain.'}
        resetKey={`${search}|${asset}|${version}|${size}|${chainId}`}
        rowKey={(row) => row.address}
        onRowClick={(row) => navigate(`/vaults/${row.chainId}/${row.address}`)}
      />
    </div>
  )
}
