import { useQuery } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { useMemo } from 'react'
import { useParams } from 'react-router'
import { z } from 'zod'
import { AddressLink, Apy, chainName, PageHeader, Section, Stat, StatGrid, TokenIcon, Utilization } from '@/components/data/display'
import { Param } from '@/components/blue/MarketInsights'
import { asMeta, ProtocolBadge } from '@/components/protocols/ProtocolBadge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { fmt } from '@/lib/format'
import { EULER_API } from '@/lib/protocols/euler'
import { useLendingRows } from '@/lib/protocols/rows'
import { protocolIds, protocols, type LendingRow, type ProtocolId } from '@/lib/protocols/types'

/** Key of a row from its route: /lend/:protocol/:chainId/:a/:b? (pool + asset, or a single id). */
function keyFrom(protocol: ProtocolId, chainId: number, parts: string[]) {
  return `${protocol}:${chainId}:${parts.map((p) => p.toLowerCase()).join(':')}`
}

/** Read-only detail page for markets of protocols other than Morpho (stage 1 of the multi-protocol plan). */
export function LendDetail() {
  const params = useParams()
  const protocol = params.protocol as ProtocolId
  const chainId = Number(params.chainId)
  const parts = (params['*'] ?? '').split('/').filter(Boolean)
  const chains = useMemo(() => [chainId], [chainId])
  const { rows, isLoading, settling, failed } = useLendingRows(chains)
  if (!protocolIds.includes(protocol)) return <Alert variant="destructive"><AlertDescription>Unknown protocol “{params.protocol}”.</AlertDescription></Alert>
  const key = keyFrom(protocol, chainId, parts)
  const row = rows.find((r) => r.key === key)
  const protocolFailed = failed.find((f) => f.protocol === protocol)

  if (!row) {
    if (protocolFailed) return <Alert variant="destructive"><AlertDescription>Could not load {protocols[protocol].name}: {protocolFailed.error.message}</AlertDescription></Alert>
    if (isLoading || settling) return <Skeleton className="h-64 w-full" />
    return <Alert><AlertDescription>This {protocols[protocol].name} market is not listed on {chainName(chainId)}.</AlertDescription></Alert>
  }
  return <LendDetailView row={row} />
}

function LendDetailView({ row }: { row: LendingRow }) {
  const loan = asMeta(row.loan)
  const collateral = asMeta(row.collateral)
  const title = row.kind === 'pool' ? `${row.loan?.symbol ?? 'Asset'} · ${row.venue ?? protocols[row.protocol].name}` : `${row.collateral?.symbol ?? '?'} / ${row.loan?.symbol ?? '?'}`
  return (
    <div className="space-y-4">
      <PageHeader
        title={<span className="flex items-center gap-2"><span className="flex -space-x-1.5">{collateral && <TokenIcon token={collateral} className="size-7" />}<TokenIcon token={loan} className="size-7" /></span>{title}</span>}
        meta={<><ProtocolBadge protocol={row.protocol} /><Badge variant="secondary" className="h-5 text-[11px]">{chainName(row.chainId)}</Badge>{row.flags?.map((f) => <Badge key={f} variant="outline" className="h-5 text-[11px] text-warning">{f}</Badge>)}</>}
        actions={<a href={protocols[row.protocol].site} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">Open in {protocols[row.protocol].name} <ExternalLink className="size-3" /></a>}
      />
      <Alert><AlertDescription>Read-only for now: supplying and borrowing on {protocols[row.protocol].name} from this console comes in the next stage.</AlertDescription></Alert>
      <StatGrid>
        <Stat label="Total supply" value={row.supplyUsd == null ? '—' : fmt.usd(row.supplyUsd)} sub={row.supplyAssets != null ? `${fmt.amount(row.supplyAssets, row.loan?.decimals)} ${row.loan?.symbol ?? ''}` : undefined} />
        <Stat label="Total borrow" value={fmt.usd(row.borrowUsd)} sub={row.borrowAssets != null ? `${fmt.amount(row.borrowAssets, row.loan?.decimals)} ${row.loan?.symbol ?? ''}` : undefined} />
        <Stat label="Liquidity" value={fmt.usd(row.liquidityUsd)} />
        <Stat label="Utilization" value={<Utilization value={row.utilization} />} />
        <Stat label="Supply APY" value={<Apy value={row.supplyApy} className="text-success" />} />
        <Stat label="Borrow APY" value={<Apy value={row.borrowApy} />} />
      </StatGrid>
      <Section title="Parameters">
        <Card className="py-0"><CardContent className="px-3 py-1">
          <Param label="Protocol" value={protocols[row.protocol].name} />
          <Param label="Type" value={row.kind === 'pool' ? 'Shared pool (any enabled collateral backs the loan; one health factor per account)' : 'Isolated (one collateral, one loan asset)'} />
          {row.venue && <Param label="Venue" value={row.venue} />}
          {row.loan && <Param label="Loan asset" value={<AddressLink chainId={row.chainId} address={row.loan.address} label={row.loan.symbol ?? undefined} />} />}
          {row.collateral && <Param label="Collateral" value={<AddressLink chainId={row.chainId} address={row.collateral.address} label={row.collateral.symbol ?? undefined} />} />}
          {row.kind === 'isolated' && row.lltv != null && <Param label="Liquidation LTV" value={fmt.pct(row.lltv, 1)} />}
          {row.maxLtv != null && <Param label={row.kind === 'pool' ? 'Max LTV as collateral' : 'Max LTV'} value={fmt.pct(row.maxLtv, 1)} />}
          {row.kind === 'pool' && row.lltv != null && <Param label="Liquidation threshold as collateral" value={fmt.pct(row.lltv, 1)} />}
        </CardContent></Card>
      </Section>
      {row.protocol === 'euler' && <EulerCollaterals chainId={row.chainId} vault={row.key.split(':')[2]!} />}
    </div>
  )
}

const collateralSchema = z.object({
  data: z.array(z.object({
    collateral: z.string(),
    collateralSymbol: z.string(),
    assetSymbol: z.string(),
    borrowLTV: z.union([z.string(), z.number()]).transform(Number),
    liquidationLTV: z.union([z.string(), z.number()]).transform(Number),
  })),
})

/** Euler: each accepted collateral vault with its own borrow and liquidation LTV. */
function EulerCollaterals({ chainId, vault }: { chainId: number; vault: string }) {
  const query = useQuery({
    queryKey: ['euler', 'collaterals', chainId, vault],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${EULER_API}/evk/vaults/${chainId}/${vault}/collaterals`, { signal })
      if (!response.ok) throw new Error(`Euler API ${response.status}`)
      return collateralSchema.parse(await response.json()).data
    },
    staleTime: 5 * 60_000,
  })
  return (
    <Section title="Accepted collateral">
      <div className="overflow-hidden rounded-md border bg-card">
        {query.isPending ? <Skeleton className="h-20 w-full" />
          : query.isError ? <p className="p-3 text-xs text-destructive">Could not load the collateral list.</p>
          : !query.data.length ? <p className="p-3 text-xs text-muted-foreground">No collateral accepted.</p>
          : (
            <Table>
              <TableHeader><TableRow className="text-[11px]"><TableHead className="h-7 px-3">Collateral vault</TableHead><TableHead className="h-7 px-3">Asset</TableHead><TableHead className="h-7 px-3 text-right">Borrow LTV</TableHead><TableHead className="h-7 px-3 text-right">Liquidation LTV</TableHead></TableRow></TableHeader>
              <TableBody className="num text-xs">
                {query.data.filter((c) => c.liquidationLTV > 0).map((c) => (
                  <TableRow key={c.collateral}>
                    <TableCell className="px-3"><AddressLink chainId={chainId} address={c.collateral} label={c.collateralSymbol} /></TableCell>
                    <TableCell className="px-3">{c.assetSymbol}</TableCell>
                    <TableCell className="px-3 text-right">{fmt.pct(c.borrowLTV / 10_000, 1)}</TableCell>
                    <TableCell className="px-3 text-right">{fmt.pct(c.liquidationLTV / 10_000, 1)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
      </div>
    </Section>
  )
}

