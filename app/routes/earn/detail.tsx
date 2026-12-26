import { ExternalLink } from 'lucide-react'
import { useCallback, useMemo } from 'react'
import { useParams } from 'react-router'
import { AddressLink, Apy, chainName, PageHeader, Section, Stat, StatGrid, TokenIcon } from '@/components/data/display'
import { Param } from '@/components/blue/MarketInsights'
import { asMeta, ProtocolBadge } from '@/components/protocols/ProtocolBadge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { fmt } from '@/lib/format'
import { chainKey } from '@/lib/morpho-api/onchain'
import { useEarnRows } from '@/lib/protocols/earn'
import { protocolIds, protocols, type ProtocolId } from '@/lib/protocols/types'

/** Read-only detail page for earn vaults of protocols other than Morpho (stage 1). */
export function EarnDetail() {
  const params = useParams()
  const protocol = params.protocol as ProtocolId
  const chainId = Number(params.chainId)
  const chains = useMemo(() => [chainId], [chainId])
  const everything = useCallback(() => true, [])
  const { rows, loadingProtocols, failed } = useEarnRows(chains, everything)
  if (!protocolIds.includes(protocol)) return <Alert variant="destructive"><AlertDescription>Unknown protocol “{params.protocol}”.</AlertDescription></Alert>
  const key = `${protocol}:${chainKey(chainId, params.address ?? '')}`
  const row = rows.find((r) => r.key === key)
  if (!row) {
    const failure = failed.find((f) => f.protocol === protocol)
    if (failure) return <Alert variant="destructive"><AlertDescription>Could not load {protocols[protocol].name}: {failure.error.message}</AlertDescription></Alert>
    if (loadingProtocols.length) return <Skeleton className="h-64 w-full" />
    return <Alert><AlertDescription>This {protocols[protocol].name} vault is not listed on {chainName(chainId)}.</AlertDescription></Alert>
  }
  return (
    <div className="space-y-4">
      <PageHeader
        title={<span className="flex items-center gap-2"><TokenIcon token={asMeta(row.asset)} className="size-7" />{row.name}</span>}
        meta={<><ProtocolBadge protocol={row.protocol} /><Badge variant="outline" className="h-5 text-[11px]">{row.kind}</Badge><Badge variant="secondary" className="h-5 text-[11px]">{chainName(row.chainId)}</Badge><AddressLink chainId={row.chainId} address={row.address} /></>}
        actions={<a href={protocols[row.protocol].site} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">Open in {protocols[row.protocol].name} <ExternalLink className="size-3" /></a>}
      />
      <Alert><AlertDescription>Read-only for now: depositing into {protocols[row.protocol].name} vaults from this console comes in the next stage.</AlertDescription></Alert>
      <StatGrid>
        <Stat label="Total deposits" value={fmt.usd(row.tvlUsd)} sub={row.totalAssets != null ? `${fmt.amount(row.totalAssets, row.asset?.decimals)} ${row.asset?.symbol ?? ''}` : undefined} />
        <Stat label="APY" value={<Apy value={row.apy} className="text-success" />} />
        <Stat label="Performance fee" value={row.fee == null ? '—' : fmt.pct(row.fee, 0)} />
        <Stat label="Curator" value={row.curator?.name ?? '—'} />
      </StatGrid>
      <Section title="Parameters">
        <Card className="py-0"><CardContent className="px-3 py-1">
          <Param label="Protocol" value={protocols[row.protocol].name} />
          <Param label="Type" value={`${row.kind} (ERC-4626)`} />
          {row.asset && <Param label="Asset" value={<AddressLink chainId={row.chainId} address={row.asset.address} label={row.asset.symbol ?? undefined} />} />}
          <Param label="Vault" value={<AddressLink chainId={row.chainId} address={row.address} label={row.symbol} />} />
        </CardContent></Card>
      </Section>
    </div>
  )
}
