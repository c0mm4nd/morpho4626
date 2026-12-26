import { useMemo } from 'react'
import { formatUnits } from 'viem'
import { useNavigate } from 'react-router'
import { useAccount, useChainId } from 'wagmi'
import { Apy, chainName, PageHeader, TokenIcon, TokenPair, Utilization } from '@/components/data/display'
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
import { useMarketRows, type MarketRow } from '@/lib/morpho-api/rows'

const col = columnsFor<MarketRow>()

const chainColumn = col.accessor((row) => chainName(row.chainId), {
  id: 'chain', header: 'Chain', sortFn: 'text',
  cell: ({ row }) => <ChainBadge chainId={row.original.chainId} />,
})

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
  lists: ['chain', 'collateral', 'loan', 'lltv'] as const,
  numbers: ['minSupply', 'minLiquidity', 'minSupplyApy', 'maxBorrowApy', 'minUtil', 'maxUtil'] as const,
  flags: ['mine', 'small'] as const,
}
type FilterKey = (typeof filterKeys)[keyof typeof filterKeys][number]

/** A hand-edited LLTV that is not a wad integer stays visible as-is. */
const lltvLabel = (value: string) => (/^\d{16,}$/.test(value) ? fmt.wadPct(BigInt(value), 1) : value)

const pctOf = (wad: bigint | undefined) => (wad == null ? undefined : Number(formatUnits(wad, 18)))

export function Markets() {
  const chainId = useChainId()
  const navigate = useNavigate()
  const { address } = useAccount()
  const filters = useUrlFilters<FilterKey>(filterKeys)
  const chainIds = useMemo(() => resolveNetwork(filters.text.network, chainId), [filters.text.network, chainId])
  const allChains = chainIds.length > 1
  const { rows, isLoading, error, incomplete, retry, settling, rewardsError } = useMarketRows(chainIds)
  const { blue: positions } = useUserPositions(address)
  const mine = useMemo(() => new Set((positions.data ?? [])
    .filter((p) => p.supply_shares > 0n || p.borrow_shares > 0n || p.collateral_assets > 0n)
    .map((p) => chainKey(p.chain_id, p.market_id))), [positions.data])
  const tableColumns = useMemo(() => (allChains ? [columns[0]!, chainColumn, ...columns.slice(1)] : columns), [allChains])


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
    return (row: (typeof rows)[number], skip?: string) =>
      (skip === 'chain' || !allChains || inList(lists.chain, String(row.chainId))) &&
      (skip === 'collateral' || inTokenList(lists.collateral, row.chainId, row.api.collateral_token)) &&
      (skip === 'loan' || inTokenList(lists.loan, row.chainId, row.api.loan_token)) &&
      (skip === 'lltv' || inList(lists.lltv, row.lltv.toString())) &&
      (!byMine || mine.has(chainKey(row.chainId, row.id))) &&
      // Small markets are hidden unless asked for, matched by the user's own position, or of unknown size.
      (skip === 'small' || flags.small || byMine || row.supplyUsd == null || row.supplyUsd >= SMALL_MARKET_USD) &&
      atLeast(row.supplyUsd, numbers.minSupply) &&
      atLeast(row.liquidityUsd, numbers.minLiquidity) &&
      atLeast(row.supplyApy, numbers.minSupplyApy) &&
      atMost(row.borrowApy, numbers.maxBorrowApy) &&
      atLeast(pctOf(row.utilization), numbers.minUtil) &&
      atMost(pctOf(row.utilization), numbers.maxUtil) &&
      (!query || [row.collateral?.symbol, row.loan?.symbol, row.id, row.api.collateral_token, row.api.loan_token].some((v) => v?.toLowerCase().includes(query)))
  }, [lists, numbers, flags, text, mine, byMine, allChains])
  const filtered = useMemo(() => rows.filter((row) => matches(row)), [rows, matches])
  const facets = useMemo(() => ({
    chain: facetOptions(rows, rows.filter((r) => matches(r, 'chain')), (r) => String(r.chainId), (r) => chainName(r.chainId), undefined, lists.chain),
    collateral: facetOptions(rows, rows.filter((r) => matches(r, 'collateral')), (r) => chainKey(r.chainId, r.api.collateral_token), (r) => `${r.collateral?.symbol ?? r.api.collateral_token.slice(0, 8)}${allChains ? ` · ${chainName(r.chainId)}` : ''}`, (r) => <TokenIcon token={r.collateral} className="size-4" />, lists.collateral),
    loan: facetOptions(rows, rows.filter((r) => matches(r, 'loan')), (r) => chainKey(r.chainId, r.api.loan_token), (r) => `${r.loan?.symbol ?? r.api.loan_token.slice(0, 8)}${allChains ? ` · ${chainName(r.chainId)}` : ''}`, (r) => <TokenIcon token={r.loan} className="size-4" />, lists.loan),
    lltv: facetOptions(rows, rows.filter((r) => matches(r, 'lltv')), (r) => r.lltv.toString(), (r) => fmt.wadPct(r.lltv, 1), undefined, lists.lltv, lltvLabel)
      .sort((a, b) => Number(!!a.stale) - Number(!!b.stale) || (a.stale || b.stale ? 0 : Number(BigInt(b.value) - BigInt(a.value)))),
  }), [rows, matches, lists, allChains])
  // Rows that turning on "Show small" would actually add, given every other active filter.
  const hiddenSmall = flags.small || byMine ? 0 : rows.filter((r) => r.supplyUsd != null && r.supplyUsd < SMALL_MARKET_USD && matches(r, 'small')).length
  const mineCount = useMemo(() => rows.filter((r) => mine.has(chainKey(r.chainId, r.id))).length, [rows, mine])

  return (
    <div className="space-y-4">
      <PageHeader title="Markets" description={`Morpho Blue markets listed on ${allChains ? `${chainIds.length} chains` : chainName(chainIds[0]!)}. Supply, borrow and manage collateral directly.`} />
      {error && <Alert variant="destructive"><AlertDescription>Could not load markets: {String(error.message)}</AlertDescription></Alert>}
      <MineNotice state={mineMode} noun="positions" onRetry={() => positions.refetch()} onClear={() => filters.update({ mine: false })} />
      {rewardsError && <p className="text-[11px] text-muted-foreground">Merkl rewards are unavailable right now, so reward APRs are not shown.</p>}
      <ChainReadNotice incomplete={incomplete} noun="market" onRetry={retry} />
      <div className="space-y-2">
        <ListToolbar status={isLoading ? 'Loading…' : mineMode === 'loading' ? 'Loading your positions…' : mineMode === 'error' ? 'Your positions could not be loaded' : `${filtered.length} of ${rows.length} markets${settling ? ' · loading on-chain data…' : ''}`}>
          <NetworkSelect value={text.network} fallback={chainId} onChange={(network) => filters.update({ network, chain: undefined })} />
          <SearchInput key={filters.epoch} value={text.q} onChange={(q) => filters.update({ q })} placeholder="Symbol, market id or token address" />
          {allChains && <FacetedFilter title="Chain" options={facets.chain} selected={lists.chain} onChange={(chain) => filters.update({ chain })} />}
          <FacetedFilter title="Collateral" options={facets.collateral} selected={lists.collateral} onChange={(collateral) => filters.update({ collateral })} />
          <FacetedFilter title="Loan asset" options={facets.loan} selected={lists.loan} onChange={(loan) => filters.update({ loan })} />
          <FacetedFilter title="LLTV" options={facets.lltv} selected={lists.lltv} onChange={(lltv) => filters.update({ lltv })} />
          <RangeFilters fields={rangeFields} values={rawNumbers} onChange={(values) => filters.update(values)} />
          <MineToggle label="My positions" state={mineMode} connected={!!address} count={mineCount} partial={!!address && positions.isError} onChange={(mine) => filters.update({ mine })} />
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
        loading={isLoading || mineMode === 'loading' || (settling && filtered.length === 0)}
        initialSorting={[{ id: 'supply', desc: true }]}
        empty={mineMode === 'error' ? 'Your positions could not be loaded.' : rows.length > 0 ? (
          <span className="inline-flex flex-col items-center gap-2">
            <span>No markets match these filters{incomplete.length > 0 ? ' among those that loaded (see the notice above)' : ''} ({rows.length} {allChains ? 'in total' : 'on this chain'}{hiddenSmall ? `, ${hiddenSmall} small ones hidden` : ''}).</span>
            <span className="flex gap-2">
              {hiddenSmall > 0 && <Button size="sm" variant="outline" onClick={() => filters.update({ small: true })}>Show small markets</Button>}
              {filters.active && <Button size="sm" variant="outline" onClick={filters.reset}>Reset filters</Button>}
            </span>
          </span>
        ) : allChains ? 'No markets.' : 'No markets on this chain.'}
        resetKey={`${filters.key}|${chainIds.join()}`}
        rowKey={(row) => chainKey(row.chainId, row.id)}
        onRowClick={(row) => navigate(`/markets/${row.chainId}/${row.id}`)}
      />
    </div>
  )
}
