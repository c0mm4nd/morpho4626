import { ChainBadge } from '@/components/filters/NetworkSelect'
import { ProtocolIcon } from '@/components/data/icons'
import { OtherPositions } from '@/components/protocols/OtherPositions'
import { Eye } from 'lucide-react'
import { borrowApyOf, supplyApyOf } from '@/lib/blue/accrual'
import { MerklRewards } from '@/components/rewards/MerklRewards'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { isAddress, zeroAddress, type Address } from 'viem'
import { useAccount } from 'wagmi'
import {
  AddressLink, Apy, HealthFactor, PageHeader, Section, Stat, StatGrid, TokenLabel, TokenPair, VersionBadge,
} from '@/components/data/display'
import { columnsFor, DataTable, type Columns } from '@/components/data/DataTable'
import { WalletButton } from '@/components/layout/WalletButton'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useDashboard, type MarketPositionRow, type VaultPositionRow } from '@/lib/dashboard/useDashboard'
import { fmt } from '@/lib/format'

const vcol = columnsFor<VaultPositionRow>()
const vaultColumns: Columns<VaultPositionRow> = [
  vcol.accessor('name', {
    header: 'Vault', sortFn: 'text',
    cell: ({ row }) => <TokenLabel token={row.original.asset} sub={<span className="inline-flex items-center gap-1">{row.original.name} <VersionBadge version={row.original.version} /></span>} />,
  }),
  vcol.accessor((row) => row.chainId, { id: 'chain', header: 'Chain', sortFn: 'basic', cell: ({ row }) => <ChainBadge chainId={row.original.chainId} /> }),
  vcol.accessor((row) => row.usd ?? -1, {
    id: 'value', header: 'Deposited', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => (
      <span className="block leading-tight">
        <span className="block">{fmt.usd(row.original.usd)}</span>
        <span className="block text-[11px] text-muted-foreground">{fmt.amount(row.original.assets, row.original.asset?.decimals, 4)} {row.original.asset?.symbol}</span>
      </span>
    ),
  }),
  vcol.accessor((row) => row.apy ?? -1, { id: 'apy', header: 'APY (24h)', sortFn: 'basic', meta: { align: 'right' }, cell: ({ row }) => <Apy value={row.original.apy} className="text-success" /> }),
]

const mcol = columnsFor<MarketPositionRow>()
const amountCell = (value: bigint, decimals?: number, symbol?: string | null, usd?: number | null) => value === 0n
  ? <span className="text-muted-foreground">—</span>
  : (
    <span className="block leading-tight">
      <span className="block">{fmt.usd(usd)}</span>
      <span className="block text-[11px] text-muted-foreground">{fmt.amount(value, decimals, 4)} {symbol}</span>
    </span>
  )
const marketColumns: Columns<MarketPositionRow> = [
  mcol.accessor((row) => `${row.collateral?.symbol}/${row.loan?.symbol}`, {
    id: 'market', header: 'Market', sortFn: 'text',
    cell: ({ row }) => row.original.position.market.params.collateralToken === zeroAddress
      ? <TokenLabel token={row.original.loan} sub="Idle market" />
      : <TokenPair collateral={row.original.collateral} loan={row.original.loan} sub={`LLTV ${fmt.limit(row.original.position.market.params.lltv)}`} />,
  }),
  mcol.accessor((row) => row.chainId, { id: 'chain', header: 'Chain', sortFn: 'basic', cell: ({ row }) => <ChainBadge chainId={row.original.chainId} /> }),
  mcol.accessor((row) => row.supplyUsd ?? -1, {
    id: 'supplied', header: 'Supplied', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => row.original.accrued || row.original.position.supplyAssets === 0n
      ? amountCell(row.original.position.supplyAssets, row.original.loan?.decimals, row.original.loan?.symbol, row.original.supplyUsd)
      : <span title="Interest rate unreadable: amount as of the last on-chain update">≥ {amountCell(row.original.position.supplyAssets, row.original.loan?.decimals, row.original.loan?.symbol, row.original.supplyUsd)}</span>,
  }),
  mcol.accessor((row) => row.collateralUsd ?? -1, {
    id: 'collateral', header: 'Collateral', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => amountCell(row.original.position.collateral, row.original.collateral?.decimals, row.original.collateral?.symbol, row.original.collateralUsd),
  }),
  mcol.accessor((row) => row.borrowUsd ?? -1, {
    id: 'borrowed', header: 'Borrowed', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => row.original.accrued
      ? amountCell(row.original.position.borrowAssets, row.original.loan?.decimals, row.original.loan?.symbol, row.original.borrowUsd)
      : row.original.position.borrowAssets === 0n ? amountCell(0n)
      : <span className="text-destructive" title="Interest rate unreadable: amount as of the last on-chain update, real debt is higher">≥ {amountCell(row.original.position.borrowAssets, row.original.loan?.decimals, row.original.loan?.symbol, row.original.borrowUsd)}</span>,
  }),
  mcol.accessor((row) => Number(row.position.ltv ?? 0n), {
    id: 'ltv', header: 'LTV', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => row.original.position.borrowShares === 0n ? '—'
      : !row.original.riskKnown ? <span className="text-destructive" title="Oracle price or interest rate could not be read">Unknown</span>
      : fmt.ltv(row.original.position.ltv, row.original.position.market.params.lltv),
  }),
  mcol.accessor((row) => (row.position.borrowShares === 0n ? Number.MAX_SAFE_INTEGER : !row.riskKnown ? -1 : Number(row.position.healthFactor ?? 0n)), {
    id: 'hf', header: 'Health', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => row.original.position.borrowShares === 0n ? <span className="text-muted-foreground">—</span>
      : !row.original.riskKnown ? <span className="text-destructive" title="Oracle price or interest rate could not be read">Unknown</span>
      : <HealthFactor value={row.original.position.healthFactor} />,
  }),
  mcol.accessor((row) => borrowApyOf(row.position.market), {
    id: 'rate', header: 'Supply / Borrow APY', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => (
      row.original.apyKnown
        ? <span><Apy value={supplyApyOf(row.original.position.market)} className="text-success" /> / <Apy value={borrowApyOf(row.original.position.market)} /></span>
        : <span className="text-muted-foreground" title="The interest rate could not be read">— / —</span>
    ),
  }),
]

export function Dashboard() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const { address: connected } = useAccount()
  const watched = params.get('address')
  const user = (watched && isAddress(watched) ? watched : connected) as Address | undefined
  const [draft, setDraft] = useState('')
  const { markets, vaults, summary, gaps, isLoading, offline, error } = useDashboard(user)
  const loadingValue = isLoading ? <Skeleton className="h-6 w-20" /> : undefined

  const watch = (
    <form
      className="flex w-full items-center gap-2 sm:w-auto"
      onSubmit={(e) => {
        e.preventDefault()
        if (isAddress(draft)) setParams({ address: draft })
      }}
    >
      <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Watch any address 0x…" className="h-8 w-full font-mono text-xs sm:w-80 md:text-xs" />
      <Button size="sm" variant="outline" className="h-8" type="submit" disabled={!isAddress(draft)}><Eye /> View</Button>
      {watched && <Button size="sm" variant="ghost" className="h-8" type="button" onClick={() => setParams({})}>Clear</Button>}
    </form>
  )

  if (!user) {
    return (
      <div className="space-y-4">
        <PageHeader title="Dashboard" description="Positions across every supported chain." actions={watch} />
        <Card className="items-center gap-3 border-dashed py-16 text-center shadow-none">
          <p className="text-sm font-medium">Connect a wallet or watch an address</p>
          <p className="max-w-sm text-xs text-muted-foreground">View Morpho totals and positions on Aave, Spark, Lista, Fluid and Euler.</p>
          <WalletButton />
        </Card>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Dashboard"
        meta={<>{watched && <Badge variant="outline" className="h-5 gap-1 text-[11px]"><Eye className="size-3" /> Watching</Badge>}<AddressLink chainId={1} address={user} /></>}
        actions={watch}
      />
      {/* API errors carry the full request URL (with every market id); the path is enough here. */}
      {error && <Alert variant="destructive"><AlertDescription>Some position data could not be loaded: {error.message.split('?')[0]}</AlertDescription></Alert>}
      {offline && <Alert><AlertDescription>Positions are still loading and will update when the connection returns; nothing below is final yet.</AlertDescription></Alert>}
      {!isLoading && <DashboardGaps gaps={gaps} />}
      <h2 className="flex items-center gap-1.5 text-sm font-medium"><ProtocolIcon protocol="morpho" />Morpho overview</h2>
      <StatGrid>
        <Stat label="Net worth" value={loadingValue ?? fmt.usd(summary.netUsd)} sub={!isLoading && summary.partial ? 'Partial: see notice' : undefined} hint="Vault deposits + market supply + collateral − debt" />
        <Stat label="Earning" value={loadingValue ?? fmt.usd(summary.earningUsd)}
          sub={isLoading ? undefined : [
            summary.earningPartial && 'Partial',
            summary.avgEarnApy != null ? `${fmt.pct(summary.avgEarnApy)} avg APY${summary.avgApyPartial ? ' (known rates only)' : ''}` : summary.earningUsd > 0 ? 'Avg APY unknown' : null,
          ].filter(Boolean).join(' · ') || undefined} />
        <Stat label="Collateral" value={loadingValue ?? fmt.usd(summary.collateralUsd)} sub={!isLoading && summary.collateralPartial ? 'Partial' : undefined} />
        <Stat label="Debt" value={loadingValue ?? fmt.usd(summary.borrowUsd)} sub={!isLoading && summary.debtPartial ? 'Partial' : undefined} />
        <Stat label="Lowest health" hint="Health factor below 1.0 is liquidatable"
          value={loadingValue ?? (gaps.healthUnknown > 0 || gaps.debtsUnknown ? <span className="text-destructive">Unknown</span> : <HealthFactor value={summary.lowestHf} />)}
          sub={!isLoading && gaps.debtsUnknown ? 'Market positions unavailable' : !isLoading && gaps.healthUnknown > 0 ? `${gaps.healthUnknown} unknown${summary.lowestHf != null ? ` · lowest known ${fmt.hf(summary.lowestHf)}` : ''}` : undefined} />
        <Stat label="Positions" value={loadingValue ?? `${vaults.length + markets.length + gaps.missingMarkets + gaps.missingVaults}${gaps.discoveryFailed.length ? '+' : ''}`}
          sub={isLoading ? undefined : `${vaults.length + gaps.missingVaults} vaults · ${markets.length + gaps.missingMarkets} markets${gaps.missingMarkets + gaps.missingVaults ? ` (${gaps.missingMarkets + gaps.missingVaults} unreadable)` : ''}`} />
      </StatGrid>
      <Section title="Market positions">
        <DataTable
          columns={marketColumns}
          data={markets}
          loading={isLoading}
          initialSorting={[{ id: 'hf', desc: false }]}
          rowKey={(row) => `${row.chainId}:${row.marketId}`}
          empty={gaps.debtsUnknown ? 'Market positions could not be loaded.' : gaps.missingMarkets ? `${gaps.missingMarkets} market position${gaps.missingMarkets === 1 ? '' : 's'} could not be loaded.` : 'No market positions.'}
          onRowClick={(row) => navigate(`/markets/${row.chainId}/${row.marketId}`)}
        />
      </Section>
      <Section title="Vault positions">
        <DataTable
          columns={vaultColumns}
          data={vaults}
          loading={isLoading}
          initialSorting={[{ id: 'value', desc: true }]}
          rowKey={(row) => `${row.chainId}:${row.vault}`}
          empty={gaps.discoveryFailed.some((g) => g.startsWith('Vault')) ? 'Vault positions could not be loaded.' : gaps.missingVaults ? `${gaps.missingVaults} vault position${gaps.missingVaults === 1 ? '' : 's'} could not be loaded.` : 'No vault deposits.'}
          onRowClick={(row) => navigate(`/vaults/${row.chainId}/${row.vault}`)}
        />
      </Section>
      <OtherPositions user={user} />
      <MerklRewards user={user} />
    </div>
  )
}

/** Says exactly which parts of the summary are incomplete, so a partial total never reads as final. */
function DashboardGaps({ gaps }: { gaps: ReturnType<typeof useDashboard>['gaps'] }) {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const have = (n: number) => (n === 1 ? 'has' : 'have')
  const are = (n: number) => (n === 1 ? 'is' : 'are')
  const lines = [
    gaps.discoveryFailed.length > 0 && `Could not load ${gaps.discoveryFailed.join(' and ')}: the table and every total may be missing positions${gaps.debtsUnknown ? ', including debts' : ''}.`,
    gaps.unaccruedDebt > 0 && `${plural(gaps.unaccruedDebt, 'borrowing position')} could not accrue interest (rate unreadable): the debt shown is as of the last on-chain update and the real debt is higher. ${gaps.unaccruedDebt === 1 ? 'It is' : 'They are'} left out of the USD totals.`,
    gaps.unaccrued - gaps.unaccruedDebt > 0 && `${plural(gaps.unaccrued - gaps.unaccruedDebt, 'supply position')} could not accrue interest (rate unreadable): amounts are as of the last on-chain update and left out of the USD totals.`,
    gaps.healthUnknown > 0 && `${plural(gaps.healthUnknown, 'borrowing position')} without a reliable health factor (position, oracle price or interest rate unreadable): check ${gaps.healthUnknown === 1 ? 'it' : 'them'} before relying on the lowest health.`,
    gaps.missingMarkets > 0 && `${plural(gaps.missingMarkets, 'market position')} could not be loaded and ${are(gaps.missingMarkets)} left out of the table and totals.`,
    gaps.missingVaults > 0 && `${plural(gaps.missingVaults, 'vault position')} could not be loaded and ${are(gaps.missingVaults)} left out of the table and totals.`,
    gaps.unpriced > 0 && `${plural(gaps.unpriced, 'position')} ${have(gaps.unpriced)} a side without a USD price and ${are(gaps.unpriced)} left out of the USD totals entirely.`,
    gaps.apyUnknown > 0 && `${plural(gaps.apyUnknown, 'position')} ${have(gaps.apyUnknown)} an unknown APY and ${are(gaps.apyUnknown)} left out of the average.`,
  ].filter(Boolean) as string[]
  if (!lines.length) return null
  return (
    <Alert variant={gaps.healthUnknown > 0 || gaps.debtsUnknown || gaps.unaccruedDebt > 0 ? 'destructive' : 'default'}>
      <AlertDescription>
        <ul className="list-disc space-y-0.5 pl-4">{lines.map((line) => <li key={line}>{line}</li>)}</ul>
      </AlertDescription>
    </Alert>
  )
}
