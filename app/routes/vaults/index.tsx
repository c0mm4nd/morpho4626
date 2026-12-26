import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import { formatUnits, zeroAddress } from 'viem'
import { useAccount, useChainId } from 'wagmi'
import { Apy, chainName, PageHeader, TokenIcon, TokenLabel, VersionBadge } from '@/components/data/display'
import { columnsFor, DataTable, type Columns } from '@/components/data/DataTable'
import { facetOptions, FacetedFilter, ResetFilters } from '@/components/filters/FacetedFilter'
import { ListToolbar, SearchInput } from '@/components/filters/ListToolbar'
import { RangeChips, RangeFilters, type RangeField } from '@/components/filters/RangeFilters'
import { Switch } from '@/components/ui/switch'
import { useUrlFilters } from '@/hooks/use-url-filters'
import { useUserPositions } from '@/lib/morpho-api/hooks'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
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

const SMALL_VAULT_USD = 100_000

const rangeFields: RangeField[] = [
  { key: 'minTvl', label: 'Total deposits', unit: 'usd', bound: 'min' },
  { key: 'minApy', label: 'APY (24h)', unit: 'pct', bound: 'min' },
  { key: 'maxFee', label: 'Performance fee', unit: 'pct', bound: 'max' },
]
const filterKeys = {
  text: ['q'] as const,
  lists: ['asset', 'curator', 'version'] as const,
  numbers: ['minTvl', 'minApy', 'maxFee'] as const,
  flags: ['mine', 'small'] as const,
}
type FilterKey = (typeof filterKeys)[keyof typeof filterKeys][number]

const curatorKey = (row: VaultRow) => row.curatorInfo?.curator_id ?? (row.curator && row.curator !== zeroAddress ? row.curator.toLowerCase() : 'none')

export function Vaults() {
  const chainId = useChainId()
  const navigate = useNavigate()
  const { address } = useAccount()
  const { rows, isLoading, error, partialError, apyLoaded, total } = useVaultRows(chainId)
  const filters = useUrlFilters<FilterKey>(filterKeys)
  const { vaults: positions } = useUserPositions(address)
  const mine = useMemo(() => new Set((positions.data ?? [])
    .filter((p) => p.chain_id === chainId && p.shares > 0n)
    .map((p) => p.vault_address.toLowerCase())), [positions.data, chainId])


  const { lists, numbers, flags, text } = filters
  // `skip` leaves one facet out so its option counts reflect every *other* active filter.
  const matches = useMemo(() => {
    const query = text.q.trim().toLowerCase()
    const inList = (list: string[], value: string) => list.length === 0 || list.some((v) => v.toLowerCase() === value.toLowerCase())
    const atLeast = (value: number | null | undefined, min: number | undefined) => min == null || (value != null && value >= min)
    const atMost = (value: number | null | undefined, max: number | undefined) => max == null || (value != null && value <= max)
    return (row: (typeof rows)[number], skip?: string) =>
      (skip === 'asset' || inList(lists.asset, row.asset)) &&
      (skip === 'curator' || inList(lists.curator, curatorKey(row))) &&
      (skip === 'version' || inList(lists.version, row.version)) &&
      (!flags.mine || mine.has(row.address.toLowerCase())) &&
      (flags.small || flags.mine || row.tvlUsd == null || row.tvlUsd >= SMALL_VAULT_USD) &&
      atLeast(row.tvlUsd, numbers.minTvl) &&
      atLeast(row.apy, numbers.minApy) &&
      atMost(row.performanceFee == null ? 0 : Number(formatUnits(row.performanceFee, 18)), numbers.maxFee) &&
      (!query || [row.name, row.symbol, row.address, row.assetToken?.symbol, row.curatorInfo?.name].some((v) => v?.toLowerCase().includes(query)))
  }, [lists, numbers, flags, text, mine])
  const filtered = useMemo(() => rows.filter((row) => matches(row)), [rows, matches])
  const facets = useMemo(() => ({
    asset: facetOptions(rows, rows.filter((r) => matches(r, 'asset')), (r) => r.asset, (r) => r.assetToken?.symbol ?? r.asset.slice(0, 8), (r) => <TokenIcon token={r.assetToken} className="size-4" />, lists.asset),
    curator: facetOptions(rows, rows.filter((r) => matches(r, 'curator')), curatorKey, (r) => r.curatorInfo?.name ?? (r.curator && r.curator !== zeroAddress ? shortAddress(r.curator) : 'No curator'), (r) => (r.curatorInfo?.image_url ? <img src={r.curatorInfo.image_url} alt="" className="size-4 rounded-full" /> : undefined), lists.curator),
    version: facetOptions(rows, rows.filter((r) => matches(r, 'version')), (r) => r.version, (r) => (r.version === 'v1' ? 'MetaMorpho V1' : 'Vault V2'), undefined, lists.version),
  }), [rows, matches, lists])
  const hiddenSmall = flags.small || flags.mine ? 0 : rows.filter((r) => r.tvlUsd != null && r.tvlUsd < SMALL_VAULT_USD).length

  return (
    <div className="space-y-4">
      <PageHeader title="Vaults" description={`Listed MetaMorpho (V1) and Vault V2 on ${chainName(chainId)}. Deposit to earn curated yield.`} />
      {error && <Alert variant="destructive"><AlertDescription>Could not load vaults: {String(error.message)}</AlertDescription></Alert>}
      {!error && partialError && <Alert><AlertDescription>{partialError}</AlertDescription></Alert>}
      <div className="space-y-2">
        <ListToolbar status={isLoading ? 'Loading…' : `${filtered.length} of ${rows.length} vaults${apyLoaded < total ? ` · APY ${apyLoaded}/${total}` : ''}`}>
          <SearchInput value={text.q} onChange={(q) => filters.update({ q })} placeholder="Vault, curator, asset or address" />
          <FacetedFilter title="Asset" options={facets.asset} selected={lists.asset} onChange={(asset) => filters.update({ asset })} />
          <FacetedFilter title="Curator" options={facets.curator} selected={lists.curator} onChange={(curator) => filters.update({ curator })} />
          <FacetedFilter title="Version" options={facets.version} selected={lists.version} onChange={(version) => filters.update({ version })} />
          <RangeFilters fields={rangeFields} values={numbers} onChange={(values) => filters.update(values)} />
          {address && (
            <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs">
              <Switch checked={flags.mine} onCheckedChange={(mine) => filters.update({ mine })} className="scale-90" /> My deposits{mine.size ? ` (${mine.size})` : ''}
            </label>
          )}
          <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs" title={`Vaults under $${SMALL_VAULT_USD / 1000}k in deposits`}>
            <Switch checked={flags.small} onCheckedChange={(small) => filters.update({ small })} className="scale-90" /> Show small{hiddenSmall ? ` (+${hiddenSmall})` : ''}
          </label>
          <ResetFilters active={filters.active} onReset={filters.reset} />
        </ListToolbar>
        <RangeChips fields={rangeFields} values={numbers} onRemove={(key) => filters.update({ [key]: undefined })} />
      </div>
      <DataTable
        columns={columns}
        data={filtered}
        loading={isLoading}
        initialSorting={[{ id: 'tvl', desc: true }]}
        empty={rows.length > 0 ? (
          <span className="inline-flex flex-col items-center gap-2">
            <span>No vaults match these filters ({rows.length} on this chain{hiddenSmall ? `, ${hiddenSmall} small ones hidden` : ''}).</span>
            <span className="flex gap-2">
              {hiddenSmall > 0 && <Button size="sm" variant="outline" onClick={() => filters.update({ small: true })}>Show small vaults</Button>}
              {filters.active && <Button size="sm" variant="outline" onClick={filters.reset}>Reset filters</Button>}
            </span>
          </span>
        ) : 'No vaults on this chain.'}
        resetKey={`${filters.key}|${chainId}`}
        rowKey={(row) => row.address}
        onRowClick={(row) => navigate(`/vaults/${row.chainId}/${row.address}`)}
      />
    </div>
  )
}
