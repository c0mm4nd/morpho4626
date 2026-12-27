import { isReadOnlyChain } from '@/lib/chains'
import { ChainIcon, ProtocolIcon, CuratorIcon } from '@/components/data/icons'
import { PositionNotices } from '@/components/protocols/OtherPositions'
import { useOtherPositions } from '@/lib/protocols/positions'
import type { SortingState } from '@tanstack/react-table'
import { useCallback, useMemo, useState } from 'react'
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
import { matchesFee, useEarnRows, type EarnRow } from '@/lib/protocols/earn'
import { protocols } from '@/lib/protocols/types'
import { asMeta, ProtocolBadge } from '@/components/protocols/ProtocolBadge'
import { Badge } from '@/components/ui/badge'
import { AmountCell } from '@/routes/markets'

const col = columnsFor<EarnRow>()

const chainColumn = col.accessor((row) => chainName(row.chainId), {
  id: 'chain', header: 'Chain', sortFn: 'text',
  cell: ({ row }) => <ChainBadge chainId={row.original.chainId} />,
})

const columns: Columns<EarnRow> = [
  col.accessor('name', {
    header: 'Vault', sortFn: 'text',
    cell: ({ row }) => (
      <span className="flex min-w-0 items-center gap-2">
        <TokenIcon token={asMeta(row.original.asset, row.original.chainId)} className="size-6" />
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 font-medium text-foreground">
            <span className="truncate">{row.original.name}</span>
            {row.original.morpho ? <VersionBadge version={row.original.morpho.version} /> : <Badge variant="outline" className="h-4 px-1 text-[9px] font-normal">{row.original.kind}</Badge>}
          </span>
          <span className="block font-mono text-[11px] text-muted-foreground">{row.original.symbol ? `${row.original.symbol} · ` : ''}{shortAddress(row.original.address)}</span>
        </span>
      </span>
    ),
  }),
  col.accessor((row) => row.protocol, {
    id: 'protocol', header: 'Protocol', sortFn: 'text',
    cell: ({ row }) => <ProtocolBadge protocol={row.original.protocol} />,
  }),
  col.accessor((row) => row.asset?.symbol ?? '', {
    id: 'asset', header: 'Asset', sortFn: 'text',
    cell: ({ row }) => <TokenLabel token={asMeta(row.original.asset, row.original.chainId)} />,
  }),
  col.accessor((row) => row.curator?.name ?? '', {
    id: 'curator', header: 'Curator', sortFn: 'text',
    cell: ({ row }) => {
      const curator = row.original.curator
      const morphoCurator = row.original.morpho?.curator
      return curator ? (
        <span className="inline-flex items-center gap-1.5">
          {curator.image && <CuratorIcon src={curator.image} name={curator.name} />}
          <span>{curator.name}</span>
        </span>
      ) : morphoCurator && morphoCurator !== zeroAddress ? <span className="font-mono text-muted-foreground">{shortAddress(morphoCurator)}</span> : '—'
    },
  }),
  col.accessor((row) => row.tvlUsd ?? -1, {
    id: 'tvl', header: 'Total deposits', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <AmountCell usd={row.original.tvlUsd} amount={fmt.amount(row.original.totalAssets, row.original.asset?.decimals)} symbol={row.original.asset?.symbol} />,
  }),
  col.accessor((row) => row.fee ?? -1, {
    id: 'fee', header: 'Perf. fee', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => (row.original.fee == null ? <span className="text-muted-foreground">—</span> : fmt.limit(row.original.fee)),
  }),
  col.accessor((row) => row.apy ?? -1, {
    id: 'apy', header: 'APY', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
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
  { key: 'minApy', label: 'APY', unit: 'pct', bound: 'min' },
  { key: 'maxFee', label: 'Performance fee', unit: 'pct', bound: 'max' },
]
const filterKeys = {
  text: ['q', 'network'] as const,
  sticky: ['network'] as const,
  lists: ['chain', 'protocol', 'asset', 'curator', 'version'] as const,
  numbers: ['minTvl', 'minApy', 'maxFee'] as const,
  flags: ['mine', 'small'] as const,
}
type FilterKey = (typeof filterKeys)[keyof typeof filterKeys][number]

const curatorKey = (row: EarnRow) => row.curator?.id ?? (row.morpho?.curator && row.morpho.curator !== zeroAddress ? chainKey(row.chainId, row.morpho.curator) : 'none')

export function Vaults() {
  const chainId = useChainId()
  const navigate = useNavigate()
  const { address } = useAccount()
  const filters = useUrlFilters<FilterKey>(filterKeys)
  const chainIds = useMemo(() => resolveNetwork(filters.text.network, chainId), [filters.text.network, chainId])
  const allChains = chainIds.length > 1
  const { lists: rawLists, numbers: rawNumbers, flags, text } = filters
  const lists = useMemo(() => ({
    ...rawLists,
    protocol: rawLists.protocol.map(value => value.toLowerCase()),
    asset: qualifyTokens(rawLists.asset, chainIds),
  }), [rawLists, chainIds])
  const matchesProtocol = useCallback((protocol: string) =>
    lists.protocol.length === 0 || lists.protocol.includes(protocol), [lists.protocol])
  // A global APY sort or bound needs all eligible rates. Otherwise request only the displayed page.
  const [page, setPage] = useState({ keys: new Set<string>(), byApy: false })
  const onPage = useCallback((keys: string[], sorting: SortingState) => {
    setPage({ keys: new Set(keys), byApy: sorting.some((sort) => sort.id === 'apy') })
  }, [])
  const apyFor = useCallback(
    (vault: { key: string; tvlUsd: number | null }) => matchesProtocol('morpho')
      && (rawNumbers.minApy != null || page.keys.has(vault.key)
        || (page.byApy && (flags.small || flags.mine || vault.tvlUsd == null || vault.tvlUsd >= SMALL_VAULT_USD))),
    [flags.small, flags.mine, rawNumbers.minApy, matchesProtocol, page],
  )
  const { rows, isLoading, loadingProtocols, failed, partial, retryProtocol, error, partialError, listingWaiting, apyLoaded, apyTotal, apyFailed, retryApy, incomplete, retry, settling, rewardsError, rewardsPartial } = useEarnRows(chainIds, apyFor)
  const { vaults: positions } = useUserPositions(address, chainIds, 'deposits')
  const other = useOtherPositions(address, chainIds, 'deposits')
  const mine = new Set((positions.data ?? [])
    .filter((p) => p.shares > 0n)
    .map((p) => `morpho:${chainKey(p.chain_id, p.vault_address)}`))
  other.depositKeys.forEach((key) => mine.add(key))
  const tableColumns = useMemo(() => (allChains ? [columns[0]!, columns[1]!, chainColumn, ...columns.slice(2)] : columns), [allChains])

  const { values: numbers, ignored } = useMemo(() => sanitizeRanges(rangeFields, rawNumbers), [rawNumbers])
  const mineMode = mineState(flags.mine, address, positions)
  // Without a wallet the flag is ignored (with a notice) rather than silently emptying the list.
  const byMine = mineMode !== 'off' && mineMode !== 'disconnected'
  // `skip` leaves one facet out so its option counts reflect every *other* active filter.
  const matches = useMemo(() => {
    const query = text.q.trim().toLowerCase()
    const inList = (list: string[], value: string) => list.length === 0 || list.some((v) => v.toLowerCase() === value.toLowerCase())
    const atLeast = (value: number | null | undefined, min: number | undefined) => min == null || (value != null && value >= min)
    return (row: EarnRow, skip?: string) =>
      (skip === 'chain' || !allChains || inList(lists.chain, String(row.chainId))) &&
      (skip === 'protocol' || matchesProtocol(row.protocol)) &&
      (skip === 'asset' || lists.asset.length === 0 || (!!row.asset && inTokenList(lists.asset, row.chainId, row.asset.address))) &&
      (skip === 'curator' || inList(lists.curator, curatorKey(row))) &&
      // Version is a Morpho concept: the facet only keeps Morpho vaults of that version.
      (skip === 'version' || lists.version.length === 0 || (!!row.morpho && inList(lists.version, row.morpho.version))) &&
      (!byMine || mine.has(row.key)) &&
      (skip === 'small' || flags.small || byMine || row.tvlUsd == null || row.tvlUsd >= SMALL_VAULT_USD) &&
      atLeast(row.tvlUsd, numbers.minTvl) &&
      atLeast(row.apy, numbers.minApy) &&
      matchesFee(row.fee, numbers.maxFee) &&
      (!query || [row.name, row.symbol, row.address, row.asset?.symbol, row.curator?.name, row.kind, protocols[row.protocol].name].some((v) => v?.toLowerCase().includes(query)))
  }, [lists, numbers, flags, text, mine, byMine, allChains, matchesProtocol])
  const filtered = useMemo(() => rows.filter((row) => matches(row)), [rows, matches])
  const facets = useMemo(() => ({
    chain: facetOptions(rows, rows.filter((r) => matches(r, 'chain')), (r) => String(r.chainId), (r) => chainName(r.chainId), (r) => <ChainIcon chainId={r.chainId} />, lists.chain),
    protocol: facetOptions(rows, rows.filter((r) => matches(r, 'protocol')), (r) => r.protocol, (r) => protocols[r.protocol].name, (r) => <ProtocolIcon protocol={r.protocol} />, lists.protocol),
    asset: facetOptions(rows.filter((r) => r.asset), rows.filter((r) => r.asset && matches(r, 'asset')), (r) => chainKey(r.chainId, r.asset!.address), (r) => `${r.asset!.symbol ?? r.asset!.address.slice(0, 8)}${allChains ? ` · ${chainName(r.chainId)}` : ''}`, (r) => <TokenIcon token={asMeta(r.asset, r.chainId)} className="size-4" />, lists.asset),
    curator: facetOptions(rows, rows.filter((r) => matches(r, 'curator')), curatorKey, (r) => r.curator?.name ?? (r.morpho?.curator && r.morpho.curator !== zeroAddress ? shortAddress(r.morpho.curator) : 'No curator'), (r) => (r.curator?.image ? <CuratorIcon src={r.curator.image} name={r.curator.name} /> : undefined), lists.curator),
    version: facetOptions(rows.filter((r) => r.morpho), rows.filter((r) => r.morpho && matches(r, 'version')), (r) => r.morpho!.version, (r) => (r.morpho!.version === 'v1' ? 'MetaMorpho V1' : 'Vault V2'), undefined, lists.version),
  }), [rows, matches, lists, allChains])
  // Rows that turning on "Show small" would actually add, given every other active filter.
  const hiddenSmall = flags.small || byMine ? 0 : rows.filter((r) => r.tvlUsd != null && r.tvlUsd < SMALL_VAULT_USD && matches(r, 'small')).length
  const mineCount = useMemo(() => rows.filter((r) => mine.has(r.key)).length, [rows, mine])

  return (
    <div className="space-y-4">
      <PageHeader title="Vaults" description={`Earn products ${allChains ? `across ${chainIds.length} chains` : `on ${chainName(chainIds[0]!)}`}. ${!allChains && isReadOnlyChain(chainIds[0]!) ? 'This network is read-only.' : 'Open a product to see available actions and restrictions.'}`} />
      {(error || partialError) && <Alert variant={error ? 'destructive' : 'default'}><AlertDescription>
        {error ? 'Morpho vault listing is unavailable.' : partialError}
        <Button size="sm" variant="outline" onClick={() => retry(chainIds)}>Retry Morpho</Button>
      </AlertDescription></Alert>}
      {listingWaiting.length > 0 && <Alert><AlertDescription>The {listingWaiting.join(' and ')} vault list is still loading, so this list and its counts are incomplete.</AlertDescription></Alert>}
      {byMine && <PositionNotices positions={other} />}
      <MineNotice state={mineMode} noun="deposits" onRetry={() => positions.refetch()} onClear={() => filters.update({ mine: false })} />
      {rewardsPartial && !rewardsError && <p className="text-xs text-warning">Merkl campaign data is incomplete.</p>}
      {rewardsError && <p className="text-[11px] text-muted-foreground">Merkl rewards are unavailable right now, so reward APRs are not shown.</p>}
      <ChainReadNotice incomplete={incomplete} noun="Morpho vault" onRetry={retry} />
      {partial.map((p) => (
        <p key={p.protocol} className="text-[11px] text-muted-foreground">
          {protocols[p.protocol].name} vault data is incomplete on {p.chainIds.map(chainName).join(', ')} right now.{' '}
          <button type="button" className="underline" onClick={() => retryProtocol(p.protocol, p.chainIds)}>Retry</button>
        </p>
      ))}
      {failed.length > 0 && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            Could not load {failed.map((f) => protocols[f.protocol].name).join(', ')} vaults; they are missing from this list.
            {failed.map((f) => <Button key={f.protocol} size="sm" variant="outline" className="h-6 text-xs" onClick={() => retryProtocol(f.protocol, chainIds)}>Retry {protocols[f.protocol].name}</Button>)}
          </AlertDescription>
        </Alert>
      )}
      {apyFailed > 0 && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            APY could not be loaded for {apyFailed} vault{apyFailed === 1 ? '' : 's'}{numbers.minApy != null ? ', so the APY filter leaves them out' : ''}.
            <Button size="sm" variant="outline" className="h-6 text-xs" onClick={retryApy}>Retry</Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="space-y-2">
        <ListToolbar status={isLoading ? 'Loading…' : byMine && (other.pending || positions.isPending) ? 'Loading your deposits…' : mineMode === 'error' ? 'Morpho deposits unavailable · partial results' : `${filtered.length} of ${rows.length} vaults${loadingProtocols.length ? ` · loading ${loadingProtocols.map((p) => protocols[p].name).join(', ')}…` : settling ? ' · loading on-chain data…' : ''}${apyLoaded < apyTotal ? ` · Morpho APY ${apyLoaded}/${apyTotal}` : ''}`}>
          <NetworkSelect value={text.network} fallback={chainId} onChange={(network) => filters.update({ network, chain: undefined })} />
          <SearchInput key={filters.epoch} value={text.q} onChange={(q) => filters.update({ q })} placeholder="Vault, curator, asset or address" />
          <FacetedFilter title="Protocol" options={facets.protocol} selected={lists.protocol} onChange={(protocol) => filters.update({ protocol })} />
          {allChains && <FacetedFilter title="Chain" options={facets.chain} selected={lists.chain} onChange={(chain) => filters.update({ chain })} />}
          <FacetedFilter title="Asset" options={facets.asset} selected={lists.asset} onChange={(asset) => filters.update({ asset })} />
          <FacetedFilter title="Curator" options={facets.curator} selected={lists.curator} onChange={(curator) => filters.update({ curator })} />
          <FacetedFilter title="Version" options={facets.version} selected={lists.version} onChange={(version) => filters.update({ version })} />
          <RangeFilters fields={rangeFields} values={rawNumbers} onChange={(values) => filters.update(values)} />
          <MineToggle label="My deposits" state={mineMode} connected={!!address} count={mineCount} partial={!!address && (other.issues.length > 0 || partial.length > 0 || failed.length > 0 || (positions.isError || listingWaiting.length > 0))} pending={other.pending || positions.isPending || loadingProtocols.length > 0} onChange={(mine) => filters.update({ mine })} />
          <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs" title={`Vaults under $${SMALL_VAULT_USD / 1000}k in deposits`}>
            <Switch checked={flags.small} onCheckedChange={(small) => filters.update({ small })} className="scale-90" /> Show small{hiddenSmall ? ` (+${hiddenSmall})` : ''}
          </label>
          <ResetFilters active={filters.active} onReset={filters.reset} />
        </ListToolbar>
        <RangeChips fields={rangeFields} values={rawNumbers} ignored={ignored} onRemove={(key) => filters.update({ [key]: undefined })} />
      </div>
      <DataTable
        onPage={onPage}
        columns={tableColumns}
        data={filtered}
        loading={isLoading || (byMine && (other.pending || positions.isPending) && filtered.length === 0) || ((settling || loadingProtocols.length > 0 || listingWaiting.length > 0 || (numbers.minApy != null && apyLoaded < apyTotal)) && filtered.length === 0)}
        initialSorting={[{ id: 'tvl', desc: true }]}
        empty={(byMine && other.issues.length > 0) || partial.length > 0 || failed.length > 0 ? 'No matches among loaded rows. Some data is unavailable.' : mineMode === 'error' ? 'Your deposits could not be loaded.' : rows.length > 0 ? (
          <span className="inline-flex flex-col items-center gap-2">
            <span>No vaults match these filters{incomplete.length > 0 || apyFailed > 0 ? ' among those that loaded (see the notice above)' : ''} ({rows.length} {allChains ? 'in total' : 'on this chain'}{hiddenSmall ? `, ${hiddenSmall} small ones hidden` : ''}).</span>
            <span className="flex gap-2">
              {hiddenSmall > 0 && <Button size="sm" variant="outline" onClick={() => filters.update({ small: true })}>Show small vaults</Button>}
              {filters.active && <Button size="sm" variant="outline" onClick={filters.reset}>Reset filters</Button>}
            </span>
          </span>
        ) : allChains ? 'No vaults.' : 'No vaults on this chain.'}
        resetKey={`${filters.key}|${chainIds.join()}`}
        rowKey={(row) => row.key}
        onRowClick={(row) => navigate(row.href)}
      />
    </div>
  )
}
