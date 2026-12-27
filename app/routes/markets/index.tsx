import { isReadOnlyChain } from '@/lib/chains'
import { ChainIcon, ProtocolIcon } from '@/components/data/icons'
import { PositionNotices } from '@/components/protocols/OtherPositions'
import { useOtherPositions } from '@/lib/protocols/positions'
import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import { useAccount, useChainId } from 'wagmi'
import { Apy, chainName, PageHeader, TokenIcon, TokenLabel, TokenPair, Utilization } from '@/components/data/display'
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
import { fmt } from '@/lib/format'
import { useLendingRows } from '@/lib/protocols/rows'
import { protocolIds, protocols, type LendingRow } from '@/lib/protocols/types'
import { asMeta, ProtocolBadge } from '@/components/protocols/ProtocolBadge'
import { Badge } from '@/components/ui/badge'

const col = columnsFor<LendingRow>()

const chainColumn = col.accessor((row) => chainName(row.chainId), {
  id: 'chain', header: 'Chain', sortFn: 'text',
  cell: ({ row }) => <ChainBadge chainId={row.original.chainId} />,
})

/** Lender-side size: total supply, or (Fluid vaults, which borrow from a shared layer) borrow + liquidity. */
const sizeUsd = (row: LendingRow) => row.supplyUsd ?? (row.borrowUsd != null || row.liquidityUsd != null ? (row.borrowUsd ?? 0) + (row.liquidityUsd ?? 0) : null)

/** LLTV as the WAD string Morpho links have always used (0.86 → "860000000000000000"). */
const lltvKey = (row: LendingRow) => String(row.lltvWad)

const columns: Columns<LendingRow> = [
  col.accessor((row) => `${row.collateral?.symbol ?? ''}/${row.loan?.symbol ?? ''}`, {
    id: 'market',
    header: 'Market',
    sortFn: 'text',
    cell: ({ row }) => {
      const r = row.original
      const sub = (
        <span className="flex items-center gap-1">
          <span className="font-mono">{r.idLabel}</span>
          {r.flags?.map((f) => <Badge key={f} variant="outline" className="h-4 px-1 text-[9px] font-normal text-warning">{f}</Badge>)}
        </span>
      )
      return r.kind === 'pool'
        ? <TokenLabel token={asMeta(r.loan, r.chainId)} fallback={r.loan?.symbol ?? undefined} sub={sub} />
        : <TokenPair collateral={asMeta(r.collateral, r.chainId)} loan={asMeta(r.loan, r.chainId)} sub={sub} />
    },
  }),
  col.accessor((row) => row.protocol, {
    id: 'protocol', header: 'Protocol', sortFn: 'text',
    cell: ({ row }) => <ProtocolBadge protocol={row.original.protocol} />,
  }),
  col.accessor((row) => (row.kind === 'isolated' ? row.lltv ?? -1 : -1), {
    id: 'lltv', header: 'LLTV', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => (row.original.kind === 'isolated' && row.original.lltv != null
      ? fmt.limit(row.original.lltvWad)
      : <span className="text-muted-foreground" title="Pool: each collateral has its own liquidation threshold (see the market page)">pool</span>),
  }),
  col.accessor((row) => row.supplyUsd ?? -1, {
    id: 'supply', header: 'Total supply', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => (row.original.supplyUsd == null && row.original.protocol === 'fluid'
      ? <span className="text-muted-foreground" title="Fluid vaults borrow from Fluid's shared liquidity layer; lenders use fTokens (Vaults)">shared</span>
      : <AmountCell usd={row.original.supplyUsd} amount={fmt.amount(row.original.supplyAssets, row.original.loan?.decimals)} symbol={row.original.loan?.symbol} />),
  }),
  col.accessor((row) => row.borrowUsd ?? -1, {
    id: 'borrow', header: 'Total borrow', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <AmountCell usd={row.original.borrowUsd} amount={fmt.amount(row.original.borrowAssets, row.original.loan?.decimals)} symbol={row.original.loan?.symbol} />,
  }),
  col.accessor((row) => row.liquidityUsd ?? -1, {
    id: 'liquidity', header: 'Liquidity', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <AmountCell usd={row.original.liquidityUsd} amount={fmt.amount(row.original.liquidityAssets, row.original.loan?.decimals)} symbol={row.original.loan?.symbol} />,
  }),
  col.accessor((row) => row.utilization ?? -1, {
    id: 'utilization', header: 'Utilization', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => <Utilization value={row.original.utilization} />,
  }),
  col.accessor((row) => row.supplyApy ?? -1, {
    id: 'supplyApy', header: 'Supply APY', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => (
      <span className="inline-flex flex-col items-end">
        <Apy value={row.original.supplyApy} className="text-success" />
        <RewardBadge rewards={row.original.supplyRewards} />
      </span>
    ),
  }),
  col.accessor((row) => row.borrowApy ?? -1, {
    id: 'borrowApy', header: 'Borrow APY', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => (
      <span className="inline-flex flex-col items-end">
        <Apy value={row.original.borrowApy} />
        <RewardBadge rewards={row.original.borrowRewards} />
      </span>
    ),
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

const SMALL_MARKET_USD = 100_000

const rangeFields: RangeField[] = [
  { key: 'minSupply', label: 'Total supply', unit: 'usd', bound: 'min' },
  { key: 'minLiquidity', label: 'Liquidity', unit: 'usd', bound: 'min' },
  { key: 'minSupplyApy', label: 'Supply APY', unit: 'pct', bound: 'min' },
  { key: 'maxBorrowApy', label: 'Borrow APY', unit: 'pct', bound: 'max' },
  { key: 'minUtil', label: 'Utilization', unit: 'pct', bound: 'min' },
  { key: 'maxUtil', label: 'Utilization', unit: 'pct', bound: 'max' },
]
const filterKeys = {
  text: ['q', 'network'] as const,
  sticky: ['network'] as const,
  lists: ['chain', 'protocol', 'collateral', 'loan', 'lltv'] as const,
  numbers: ['minSupply', 'minLiquidity', 'minSupplyApy', 'maxBorrowApy', 'minUtil', 'maxUtil'] as const,
  flags: ['mine', 'small'] as const,
}
type FilterKey = (typeof filterKeys)[keyof typeof filterKeys][number]

/** A hand-edited LLTV that is not a wad integer stays visible as-is. */
const lltvLabel = (value: string) => (/^\d{16,}$/.test(value) ? fmt.limit(BigInt(value)) : value)


export function Markets() {
  const chainId = useChainId()
  const navigate = useNavigate()
  const { address } = useAccount()
  const filters = useUrlFilters<FilterKey>(filterKeys)
  const chainIds = useMemo(() => resolveNetwork(filters.text.network, chainId), [filters.text.network, chainId])
  const allChains = chainIds.length > 1
  const { rows, isLoading, loadingProtocols, settling, failed, partial, incomplete, retry, retryMorpho, listingIncomplete, rewardsError, rewardsPartial } = useLendingRows(chainIds)
  const error = failed.length === protocolIds.length ? failed[0]!.error : null
  const { blue: positions } = useUserPositions(address, chainIds, 'markets')
  const other = useOtherPositions(address, chainIds, 'markets')
  const mine = new Set((positions.data ?? [])
    .filter((p) => p.supply_shares > 0n || p.borrow_shares > 0n || p.collateral_assets > 0n)
    .map((p) => `morpho:${chainKey(p.chain_id, p.market_id)}`))
  other.marketKeys.forEach((key) => mine.add(key))
  const tableColumns = useMemo(() => (allChains ? [columns[0]!, columns[1]!, chainColumn, ...columns.slice(2)] : columns), [allChains])


  const { lists: rawLists, numbers: rawNumbers, flags, text } = filters
  const lists = useMemo(() => ({ ...rawLists, loan: qualifyTokens(rawLists.loan, chainIds), collateral: qualifyTokens(rawLists.collateral, chainIds) }), [rawLists, chainIds])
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
    return (row: LendingRow, skip?: string) =>
      (skip === 'chain' || !allChains || inList(lists.chain, String(row.chainId))) &&
      (skip === 'protocol' || inList(lists.protocol, row.protocol)) &&
      // Pool rows have no single collateral: a collateral filter only keeps isolated markets that match.
      (skip === 'collateral' || lists.collateral.length === 0 || (!!row.collateral && inTokenList(lists.collateral, row.chainId, row.collateral.address))) &&
      (skip === 'loan' || lists.loan.length === 0 || (!!row.loan && inTokenList(lists.loan, row.chainId, row.loan.address))) &&
      (skip === 'lltv' || lists.lltv.length === 0 || (row.kind === 'isolated' && row.lltv != null && inList(lists.lltv, lltvKey(row)))) &&
      (!byMine || mine.has(row.key)) &&
      // Small markets are hidden unless asked for, matched by the user's own position, or of unknown size.
      (skip === 'small' || flags.small || byMine || sizeUsd(row) == null || sizeUsd(row)! >= SMALL_MARKET_USD) &&
      atLeast(row.supplyUsd, numbers.minSupply) &&
      atLeast(row.liquidityUsd, numbers.minLiquidity) &&
      atLeast(row.supplyApy, numbers.minSupplyApy) &&
      atMost(row.borrowApy, numbers.maxBorrowApy) &&
      atLeast(row.utilization, numbers.minUtil) &&
      atMost(row.utilization, numbers.maxUtil) &&
      (!query || [row.collateral?.symbol, row.loan?.symbol, row.idLabel, row.venue, row.key, row.collateral?.address, row.loan?.address, protocols[row.protocol].name].some((v) => v?.toLowerCase().includes(query)))
  }, [lists, numbers, flags, text, mine, byMine, allChains])
  const filtered = useMemo(() => rows.filter((row) => matches(row)), [rows, matches])
  const facets = useMemo(() => ({
    chain: facetOptions(rows, rows.filter((r) => matches(r, 'chain')), (r) => String(r.chainId), (r) => chainName(r.chainId), (r) => <ChainIcon chainId={r.chainId} />, lists.chain),
    protocol: facetOptions(rows, rows.filter((r) => matches(r, 'protocol')), (r) => r.protocol, (r) => protocols[r.protocol].name, (r) => <ProtocolIcon protocol={r.protocol} />, lists.protocol),
    collateral: facetOptions(rows.filter((r) => r.collateral), rows.filter((r) => r.collateral && matches(r, 'collateral')), (r) => chainKey(r.chainId, r.collateral!.address), (r) => `${r.collateral!.symbol ?? r.collateral!.address.slice(0, 8)}${allChains ? ` · ${chainName(r.chainId)}` : ''}`, (r) => <TokenIcon token={asMeta(r.collateral, r.chainId)} className="size-4" />, lists.collateral),
    loan: facetOptions(rows.filter((r) => r.loan), rows.filter((r) => r.loan && matches(r, 'loan')), (r) => chainKey(r.chainId, r.loan!.address), (r) => `${r.loan!.symbol ?? r.loan!.address.slice(0, 8)}${allChains ? ` · ${chainName(r.chainId)}` : ''}`, (r) => <TokenIcon token={asMeta(r.loan, r.chainId)} className="size-4" />, lists.loan),
    lltv: facetOptions(rows.filter((r) => r.kind === 'isolated' && r.lltv != null), rows.filter((r) => r.kind === 'isolated' && r.lltv != null && matches(r, 'lltv')), lltvKey, (r) => fmt.limit(r.lltvWad), undefined, lists.lltv, lltvLabel)
      .sort((a, b) => Number(!!a.stale) - Number(!!b.stale) || (a.stale || b.stale ? 0 : Number(BigInt(b.value) - BigInt(a.value)))),
  }), [rows, matches, lists, allChains])
  // Rows that turning on "Show small" would actually add, given every other active filter.
  const hiddenSmall = flags.small || byMine ? 0 : rows.filter((r) => sizeUsd(r) != null && sizeUsd(r)! < SMALL_MARKET_USD && matches(r, 'small')).length
  const mineCount = useMemo(() => rows.filter((r) => mine.has(r.key)).length, [rows, mine])

  return (
    <div className="space-y-4">
      <PageHeader title="Markets" description={`Lending markets ${allChains ? `across ${chainIds.length} chains` : `on ${chainName(chainIds[0]!)}`}. ${!allChains && isReadOnlyChain(chainIds[0]!) ? 'This network is read-only.' : 'Open a product to see available actions and restrictions.'}`} />
      {error && <Alert variant="destructive"><AlertDescription>Could not load markets: {String(error.message)}</AlertDescription></Alert>}
      {byMine && <PositionNotices positions={other} />}
      <MineNotice state={mineMode} noun="positions" onRetry={() => positions.refetch()} onClear={() => filters.update({ mine: false })} />
      {rewardsPartial && !rewardsError && <p className="text-xs text-warning">Merkl campaign data is incomplete.</p>}
      {rewardsError && <p className="text-[11px] text-muted-foreground">Merkl rewards are unavailable right now, so reward APRs are not shown.</p>}
      {listingIncomplete && <p className="text-xs text-warning">Morpho market listing is incomplete.{' '}
        <button type="button" className="underline" onClick={() => retryMorpho(chainIds)}>Retry Morpho</button>
      </p>}
      <ChainReadNotice incomplete={incomplete} noun="Morpho market" onRetry={retryMorpho} />
      {partial.map((p) => (
        <p key={p.protocol} className="text-[11px] text-muted-foreground">
          {protocols[p.protocol].name} market data is incomplete on {p.chainIds.map(chainName).join(', ')}.{' '}
          <button type="button" className="underline" onClick={() => retry(p.protocol, p.chainIds)}>Retry</button>
        </p>
      ))}
      {failed.length > 0 && failed.length < protocolIds.length && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            Could not load {failed.map((f) => protocols[f.protocol].name).join(', ')}; those markets are missing from this list.
            {failed.map((f) => <Button key={f.protocol} size="sm" variant="outline" className="h-6 text-xs" onClick={() => retry(f.protocol, chainIds)}>Retry {protocols[f.protocol].name}</Button>)}
          </AlertDescription>
        </Alert>
      )}
      <div className="space-y-2">
        <ListToolbar status={isLoading ? 'Loading…' : byMine && (other.pending || positions.isPending) ? 'Loading your positions…' : mineMode === 'error' ? 'Morpho positions unavailable · partial results' : `${filtered.length} of ${rows.length} markets${loadingProtocols.length ? ` · loading ${loadingProtocols.map((p) => protocols[p].name).join(', ')}…` : settling ? ' · loading on-chain data…' : ''}`}>
          <NetworkSelect value={text.network} fallback={chainId} onChange={(network) => filters.update({ network, chain: undefined })} />
          <SearchInput key={filters.epoch} value={text.q} onChange={(q) => filters.update({ q })} placeholder="Symbol, market id or token address" />
          <FacetedFilter title="Protocol" options={facets.protocol} selected={lists.protocol} onChange={(protocol) => filters.update({ protocol })} />
          {allChains && <FacetedFilter title="Chain" options={facets.chain} selected={lists.chain} onChange={(chain) => filters.update({ chain })} />}
          <FacetedFilter title="Collateral" options={facets.collateral} selected={lists.collateral} onChange={(collateral) => filters.update({ collateral })} />
          <FacetedFilter title="Loan asset" options={facets.loan} selected={lists.loan} onChange={(loan) => filters.update({ loan })} />
          <FacetedFilter title="LLTV" options={facets.lltv} selected={lists.lltv} onChange={(lltv) => filters.update({ lltv })} />
          <RangeFilters fields={rangeFields} values={rawNumbers} onChange={(values) => filters.update(values)} />
          <MineToggle label="My positions" state={mineMode} connected={!!address} count={mineCount} partial={!!address && (other.issues.length > 0 || partial.length > 0 || failed.length > 0 || positions.isError)} pending={other.pending || positions.isPending || loadingProtocols.length > 0} onChange={(mine) => filters.update({ mine })} />
          <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs" title={`Markets under $${SMALL_MARKET_USD / 1000}k total supply`}>
            <Switch checked={flags.small} onCheckedChange={(small) => filters.update({ small })} className="scale-90" /> Show small{hiddenSmall ? ` (+${hiddenSmall})` : ''}
          </label>
          <ResetFilters active={filters.active} onReset={filters.reset} />
        </ListToolbar>
        <RangeChips fields={rangeFields} values={rawNumbers} ignored={ignored} onRemove={(key) => filters.update({ [key]: undefined })} />
      </div>
      <DataTable
        columns={tableColumns}
        data={filtered}
        loading={isLoading || (byMine && (other.pending || positions.isPending) && filtered.length === 0) || (settling && filtered.length === 0)}
        initialSorting={[{ id: 'supply', desc: true }]}
        empty={(byMine && other.issues.length > 0) || partial.length > 0 || failed.length > 0 ? 'No matches among loaded rows. Some data is unavailable.' : mineMode === 'error' ? 'Your positions could not be loaded.' : rows.length > 0 ? (
          <span className="inline-flex flex-col items-center gap-2">
            <span>No markets match these filters{incomplete.length > 0 ? ' among those that loaded (see the notice above)' : ''} ({rows.length} {allChains ? 'in total' : 'on this chain'}{hiddenSmall ? `, ${hiddenSmall} small ones hidden` : ''}).</span>
            <span className="flex gap-2">
              {hiddenSmall > 0 && <Button size="sm" variant="outline" onClick={() => filters.update({ small: true })}>Show small markets</Button>}
              {filters.active && <Button size="sm" variant="outline" onClick={filters.reset}>Reset filters</Button>}
            </span>
          </span>
        ) : allChains ? 'No markets.' : 'No markets on this chain.'}
        resetKey={`${filters.key}|${chainIds.join()}`}
        rowKey={(row) => row.key}
        onRowClick={(row) => navigate(row.href)}
      />
    </div>
  )
}
