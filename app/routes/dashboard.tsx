import { Eye } from 'lucide-react'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { isAddress, zeroAddress, type Address } from 'viem'
import { useAccount } from 'wagmi'
import {
  AddressLink, Apy, chainName, HealthFactor, PageHeader, Section, Stat, StatGrid, TokenLabel, TokenPair, VersionBadge,
} from '@/components/data/display'
import { columnsFor, DataTable, type Columns } from '@/components/data/DataTable'
import { WalletButton } from '@/components/layout/WalletButton'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useDashboard, type MarketPositionRow, type VaultPositionRow } from '@/lib/dashboard/useDashboard'
import { fmt } from '@/lib/format'

const vcol = columnsFor<VaultPositionRow>()
const vaultColumns: Columns<VaultPositionRow> = [
  vcol.accessor('name', {
    header: 'Vault', sortFn: 'text',
    cell: ({ row }) => <TokenLabel token={row.original.asset} sub={<span className="inline-flex items-center gap-1">{row.original.name} <VersionBadge version={row.original.version} /></span>} />,
  }),
  vcol.accessor((row) => row.chainId, { id: 'chain', header: 'Chain', sortFn: 'basic', cell: ({ row }) => <Badge variant="secondary" className="h-5 text-[10px]">{chainName(row.original.chainId)}</Badge> }),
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
      : <TokenPair collateral={row.original.collateral} loan={row.original.loan} sub={`LLTV ${fmt.wadPct(row.original.position.market.params.lltv, 1)}`} />,
  }),
  mcol.accessor((row) => row.chainId, { id: 'chain', header: 'Chain', sortFn: 'basic', cell: ({ row }) => <Badge variant="secondary" className="h-5 text-[10px]">{chainName(row.original.chainId)}</Badge> }),
  mcol.accessor((row) => row.supplyUsd ?? -1, {
    id: 'supplied', header: 'Supplied', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => amountCell(row.original.position.supplyAssets, row.original.loan?.decimals, row.original.loan?.symbol, row.original.supplyUsd),
  }),
  mcol.accessor((row) => row.collateralUsd ?? -1, {
    id: 'collateral', header: 'Collateral', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => amountCell(row.original.position.collateral, row.original.collateral?.decimals, row.original.collateral?.symbol, row.original.collateralUsd),
  }),
  mcol.accessor((row) => row.borrowUsd ?? -1, {
    id: 'borrowed', header: 'Borrowed', sortFn: 'basic', sortDescFirst: true, meta: { align: 'right' },
    cell: ({ row }) => amountCell(row.original.position.borrowAssets, row.original.loan?.decimals, row.original.loan?.symbol, row.original.borrowUsd),
  }),
  mcol.accessor((row) => Number(row.position.ltv ?? 0n), {
    id: 'ltv', header: 'LTV', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => row.original.position.borrowShares === 0n ? '—' : fmt.ltv(row.original.position.ltv, row.original.position.market.params.lltv),
  }),
  mcol.accessor((row) => (row.position.borrowShares === 0n ? Number.MAX_SAFE_INTEGER : Number(row.position.healthFactor ?? 0n)), {
    id: 'hf', header: 'Health', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => row.original.position.borrowShares === 0n ? <span className="text-muted-foreground">—</span> : <HealthFactor value={row.original.position.healthFactor} />,
  }),
  mcol.accessor((row) => row.position.market.borrowApy, {
    id: 'rate', header: 'Supply / Borrow APY', sortFn: 'basic', meta: { align: 'right' },
    cell: ({ row }) => (
      <span><Apy value={row.original.position.market.supplyApy} className="text-success" /> / <Apy value={row.original.position.market.borrowApy} /></span>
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
  const { markets, vaults, summary, isLoading, error } = useDashboard(user)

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
          <p className="max-w-sm text-xs text-muted-foreground">Vault deposits, market supply, collateral and debt are aggregated from the Morpho API and valued on-chain.</p>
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
      {error && <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert>}
      <StatGrid>
        <Stat label="Net worth" value={fmt.usd(summary.netUsd)} hint="Vault deposits + market supply + collateral − debt" />
        <Stat label="Earning" value={fmt.usd(summary.earningUsd)} sub={summary.avgEarnApy != null ? `${fmt.pct(summary.avgEarnApy)} avg APY` : undefined} />
        <Stat label="Collateral" value={fmt.usd(summary.collateralUsd)} />
        <Stat label="Debt" value={fmt.usd(summary.borrowUsd)} />
        <Stat label="Lowest health" value={<HealthFactor value={summary.lowestHf} />} hint="Health factor below 1.0 is liquidatable" />
        <Stat label="Positions" value={vaults.length + markets.length} sub={`${vaults.length} vaults · ${markets.length} markets`} />
      </StatGrid>
      <Section title="Market positions">
        <DataTable
          columns={marketColumns}
          data={markets}
          loading={isLoading}
          initialSorting={[{ id: 'hf', desc: false }]}
          rowKey={(row) => `${row.chainId}:${row.marketId}`}
          empty="No market positions."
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
          empty="No vault deposits."
          onRowClick={(row) => navigate(`/vaults/${row.chainId}/${row.vault}`)}
        />
      </Section>
    </div>
  )
}
