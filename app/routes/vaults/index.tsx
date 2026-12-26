import { useCallback, useMemo } from 'react'
import { useNavigate } from 'react-router'
import { formatUnits, zeroAddress } from 'viem'
import { useAccount, useChainId } from 'wagmi'
import { Apy, chainName, PageHeader, TokenIcon, TokenLabel, VersionBadge } from '@/components/data/display'
import { columnsFor, DataTable, type Columns } from '@/components/data/DataTable'
import { facetOptions, FacetedFilter, inTokenList, qualifyTokens, ResetFilters } from '@/components/filters/FacetedFilter'
import { ChainReadNotice, ListToolbar, SearchInput } from '@/components/filters/ListToolbar'
import { mineState, MineNotice, MineToggle } from '@/components/filters/MineFilter'
import { RangeChips, RangeFilters, sanitizeRanges, type RangeField } from '@/components/filters/RangeFilters'
import { RewardBadge } from '@/components/rewards/RewardBadge'
import { Switch } from '@/components/ui/switch'
import { useUrlFilters } from '@/hooks/use-url-filters'
import { useUserPositions } from '@/lib/morpho-api/hooks'
import { chainKey } from '@/lib/morpho-api/onchain'
import { ChainBadge, NetworkSelect, resolveNetwork } from '@/components/filters/NetworkSelect'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { fmt, shortAddress } from '@/lib/format'
import { useVaultRows, type VaultRow } from '@/lib/morpho-api/rows'
import { AmountCell } from '@/routes/markets'

const col = columnsFor<VaultRow>()

const chainColumn = col.accessor((row) => chainName(row.chainId), {
  id: 'chain', header: 'Chain', sortFn: 'text',
  cell: ({ row }) => <ChainBadge chainId={row.original.chainId} />,
})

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
    cell: ({ row }) => (
      <span className="inline-flex flex-col items-end">
        <Apy value={row.original.apy} className="font-medium text-success" />
        <RewardBadge rewards={row.original.rewards} />
      </span>
    ),
  }),
]

const SMALL_VAULT_USD = 100_000

const rangeFields: RangeField[] = [
  { key: 'minTvl', label: 'Total deposits', unit: 'usd', bound: 'min' },
  { key: 'minApy', label: 'APY (24h)', unit: 'pct', bound: 'min' },
  { key: 'maxFee', label: 'Performance fee', unit: 'pct', bound: 'max' },
]
const filterKeys = {
  text: ['q', 'network'] as const,
  sticky: ['network'] as const,
  lists: ['chain', 'asset', 'curator', 'version'] as const,
  numbers: ['minTvl', 'minApy', 'maxFee'] as const,
  flags: ['mine', 'small'] as const,
}
type FilterKey = (typeof filterKeys)[keyof typeof filterKeys][number]

const curatorKey = (row: VaultRow) => row.curatorInfo?.curator_id ?? (row.curator && row.curator !== zeroAddress ? chainKey(row.chainId, row.curator) : 'none')

export function Vaults() {
  const chainId = useChainId()
  const navigate = useNavigate()
  const { address } = useAccount()
  const filters = useUrlFilters<FilterKey>(filterKeys)
  const chainIds = useMemo(() => resolveNetwork(filters.text.network, chainId), [filters.text.network, chainId])
  const allChains = chainIds.length > 1
  const { lists: rawLists, numbers: rawNumbers, flags, text } = filters
  // Only vaults the list can show get an APY request; everything once small vaults or an APY bound are in play.
  const apyFor = useCallback(
    (vault: { tvlUsd: number | null }) => flags.small || flags.mine || rawNumbers.minApy != null || vault.tvlUsd == null || vault.tvlUsd >= SMALL_VAULT_USD,
    [flags.small, flags.mine, rawNumbers.minApy],
  )
  const { rows, isLoading, error, partialError, listingWaiting, apyLoaded, apyTotal, apyFailed, retryApy, incomplete, retry, settling, rewardsError } = useVaultRows(chainIds, apyFor)
  const { vaults: positions } = useUserPositions(address)
  const mine = useMemo(() => new Set((positions.data ?? [])
    .filter((p) => p.shares > 0n)
    .map((p) => chainKey(p.chain_id, p.vault_address))), [positions.data])
  const tableColumns = useMemo(() => (allChains ? [columns[0]!, chainColumn, ...columns.slice(1)] : columns), [allChains])


  const lists = useMemo(() => ({ ...rawLists, asset: qualifyTokens(rawLists.asset, chainIds) }), [rawLists, chainIds])
  const { values: numbers, ignored } = useMemo(() => sanitizeRanges(rangeFields, rawNumbers), [rawNumbers])
  const mineMode = mineState(flags.mine, address, positions)
  // Without a wallet the flag is ignored (with a notice) rather than silently emptying the list.
  const byMine = mineMode !== 'off' && mineMode !== 'disconnected'
  // `skip` leaves one facet out so its option counts reflect every *other* active filter.
  const matches = useMemo(() => {
    const query = text.q.trim().toLowerCase()
    const inList = (list: string[], value: string) => list.length === 0 || list.some((v) => v.toLowerCase() === value.toLowerCase())
    const atLeast = (value: number | null | undefined, min: number | undefined) => min == null || (value != null && value >= min)
    const atMost = (value: number | null | undefined, max: number | undefined) => max == null || (value != null && value <= max)
    return (row: (typeof rows)[number], skip?: string) =>
      (skip === 'chain' || !allChains || inList(lists.chain, String(row.chainId))) &&
      (skip === 'asset' || inTokenList(lists.asset, row.chainId, row.asset)) &&
      (skip === 'curator' || inList(lists.curator, curatorKey(row))) &&
      (skip === 'version' || inList(lists.version, row.version)) &&
      (!byMine || mine.has(chainKey(row.chainId, row.address))) &&
      (skip === 'small' || flags.small || byMine || row.tvlUsd == null || row.tvlUsd >= SMALL_VAULT_USD) &&
      atLeast(row.tvlUsd, numbers.minTvl) &&
      atLeast(row.apy, numbers.minApy) &&
      atMost(row.performanceFee == null ? 0 : Number(formatUnits(row.performanceFee, 18)), numbers.maxFee) &&
      (!query || [row.name, row.symbol, row.address, row.assetToken?.symbol, row.curatorInfo?.name].some((v) => v?.toLowerCase().includes(query)))
  }, [lists, numbers, flags, text, mine, byMine, allChains])
  const filtered = useMemo(() => rows.filter((row) => matches(row)), [rows, matches])
  const facets = useMemo(() => ({
    chain: facetOptions(rows, rows.filter((r) => matches(r, 'chain')), (r) => String(r.chainId), (r) => chainName(r.chainId), undefined, lists.chain),
    asset: facetOptions(rows, rows.filter((r) => matches(r, 'asset')), (r) => chainKey(r.chainId, r.asset), (r) => `${r.assetToken?.symbol ?? r.asset.slice(0, 8)}${allChains ? ` · ${chainName(r.chainId)}` : ''}`, (r) => <TokenIcon token={r.assetToken} className="size-4" />, lists.asset),
    curator: facetOptions(rows, rows.filter((r) => matches(r, 'curator')), curatorKey, (r) => r.curatorInfo?.name ?? (r.curator && r.curator !== zeroAddress ? shortAddress(r.curator) : 'No curator'), (r) => (r.curatorInfo?.image_url ? <img src={r.curatorInfo.image_url} alt="" className="size-4 rounded-full" /> : undefined), lists.curator),
    version: facetOptions(rows, rows.filter((r) => matches(r, 'version')), (r) => r.version, (r) => (r.version === 'v1' ? 'MetaMorpho V1' : 'Vault V2'), undefined, lists.version),
  }), [rows, matches, lists, allChains])
  // Rows that turning on "Show small" would actually add, given every other active filter.
  const hiddenSmall = flags.small || byMine ? 0 : rows.filter((r) => r.tvlUsd != null && r.tvlUsd < SMALL_VAULT_USD && matches(r, 'small')).length
  const mineCount = useMemo(() => rows.filter((r) => mine.has(chainKey(r.chainId, r.address))).length, [rows, mine])

  return (
    <div className="space-y-4">
      <PageHeader title="Vaults" description={`Listed MetaMorpho (V1) and Vault V2 on ${allChains ? `${chainIds.length} chains` : chainName(chainIds[0]!)}. Deposit to earn curated yield.`} />
      {error && <Alert variant="destructive"><AlertDescription>Could not load vaults: {String(error.message)}</AlertDescription></Alert>}
      {!error && partialError && <Alert><AlertDescription>{partialError}</AlertDescription></Alert>}
      {listingWaiting.length > 0 && <Alert><AlertDescription>The {listingWaiting.join(' and ')} vault list is still loading, so this list and its counts are incomplete.</AlertDescription></Alert>}
      <MineNotice state={mineMode} noun="deposits" onRetry={() => positions.refetch()} onClear={() => filters.update({ mine: false })} />
      {rewardsError && <p className="text-[11px] text-muted-foreground">Merkl rewards are unavailable right now, so reward APRs are not shown.</p>}
      <ChainReadNotice incomplete={incomplete} noun="vault" onRetry={retry} />
      {apyFailed > 0 && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            APY could not be loaded for {apyFailed} vault{apyFailed === 1 ? '' : 's'}{numbers.minApy != null ? ', so the APY filter leaves them out' : ''}.
            <Button size="sm" variant="outline" className="h-6 text-xs" onClick={retryApy}>Retry</Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="space-y-2">
        <ListToolbar status={isLoading ? 'Loading…' : mineMode === 'loading' ? 'Loading your deposits…' : mineMode === 'error' ? 'Your deposits could not be loaded' : `${filtered.length} of ${rows.length} vaults${settling ? ' · loading on-chain data…' : ''}${apyLoaded < apyTotal ? ` · APY ${apyLoaded}/${apyTotal}` : ''}`}>
          <NetworkSelect value={text.network} fallback={chainId} onChange={(network) => filters.update({ network, chain: undefined })} />
          <SearchInput key={filters.epoch} value={text.q} onChange={(q) => filters.update({ q })} placeholder="Vault, curator, asset or address" />
          {allChains && <FacetedFilter title="Chain" options={facets.chain} selected={lists.chain} onChange={(chain) => filters.update({ chain })} />}
          <FacetedFilter title="Asset" options={facets.asset} selected={lists.asset} onChange={(asset) => filters.update({ asset })} />
          <FacetedFilter title="Curator" options={facets.curator} selected={lists.curator} onChange={(curator) => filters.update({ curator })} />
          <FacetedFilter title="Version" options={facets.version} selected={lists.version} onChange={(version) => filters.update({ version })} />
          <RangeFilters fields={rangeFields} values={rawNumbers} onChange={(values) => filters.update(values)} />
          <MineToggle label="My deposits" state={mineMode} connected={!!address} count={mineCount} partial={!!address && (positions.isError || listingWaiting.length > 0)} onChange={(mine) => filters.update({ mine })} />
          <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs" title={`Vaults under $${SMALL_VAULT_USD / 1000}k in deposits`}>
            <Switch checked={flags.small} onCheckedChange={(small) => filters.update({ small })} className="scale-90" /> Show small{hiddenSmall ? ` (+${hiddenSmall})` : ''}
          </label>
          <ResetFilters active={filters.active} onReset={filters.reset} />
        </ListToolbar>
        <RangeChips fields={rangeFields} values={rawNumbers} ignored={ignored} onRemove={(key) => filters.update({ [key]: undefined })} />
      </div>
      <DataTable
        columns={tableColumns}
        data={filtered}
        loading={isLoading || mineMode === 'loading' || ((settling || listingWaiting.length > 0 || (numbers.minApy != null && apyLoaded < apyTotal)) && filtered.length === 0)}
        initialSorting={[{ id: 'tvl', desc: true }]}
        empty={mineMode === 'error' ? 'Your deposits could not be loaded.' : rows.length > 0 ? (
          <span className="inline-flex flex-col items-center gap-2">
            <span>No vaults match these filters{incomplete.length > 0 || apyFailed > 0 ? ' among those that loaded (see the notice above)' : ''} ({rows.length} {allChains ? 'in total' : 'on this chain'}{hiddenSmall ? `, ${hiddenSmall} small ones hidden` : ''}).</span>
            <span className="flex gap-2">
              {hiddenSmall > 0 && <Button size="sm" variant="outline" onClick={() => filters.update({ small: true })}>Show small vaults</Button>}
              {filters.active && <Button size="sm" variant="outline" onClick={filters.reset}>Reset filters</Button>}
            </span>
          </span>
        ) : allChains ? 'No vaults.' : 'No vaults on this chain.'}
        resetKey={`${filters.key}|${chainIds.join()}`}
        rowKey={(row) => chainKey(row.chainId, row.address)}
        onRowClick={(row) => navigate(`/vaults/${row.chainId}/${row.address}`)}
      />
    </div>
  )
}
