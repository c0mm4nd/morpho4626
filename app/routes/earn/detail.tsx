import { ChainBadge } from '@/components/filters/NetworkSelect'
import { vaultActionsEnabled } from '@/lib/protocols/verified'
import { isAddress } from 'viem'
import { VaultAllowanceRecovery } from '@/components/tx/AllowanceRecovery'
import { isSupportedChain } from '@/lib/wagmi'
import { EarnActionPanel } from '@/components/protocols/EarnActionPanel'
import { EulerParams, ReadFailure } from '@/components/protocols/Parameters'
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
import { SPARK_SAVINGS } from '@/lib/protocols/savings'
import { useEarnRows } from '@/lib/protocols/earn'
import { protocolIds, protocols, type ProtocolId } from '@/lib/protocols/types'

const sources = {
  morpho: 'Morpho API and on-chain reads',
  spark: 'On-chain · Spark ERC-4626 vault (stablecoins estimated at par)',
  lista: 'Lista vault API and on-chain token decimals',
  fluid: 'Fluid V2 lending API',
  aave: 'AaveKit V3 API',
  euler: 'Euler Data API V3',
}


export function EarnDetail() {
  const params = useParams()
  const protocol = params.protocol as ProtocolId
  const chainId = Number(params.chainId)
  const chains = useMemo(() => [chainId], [chainId])
  const everything = useCallback(() => true, [])
  const { rows, loadingProtocols, failed, partial, retryProtocol } = useEarnRows(chains, everything, protocol)
  if (!protocolIds.includes(protocol)) return <Alert variant="destructive"><AlertDescription>Unknown protocol “{params.protocol}”.</AlertDescription></Alert>
  const key = `${protocol}:${chainKey(chainId, params.address ?? '')}`
  const row = rows.find((r) => r.key === key)
  const unavailable = failed.some((f) => f.protocol === protocol) || partial.some((p) => p.protocol === protocol)
  const failure = <ReadFailure protocol={protocol} chainId={chainId} retry={() => retryProtocol(protocol, chains)} />
  if (!row) {
    if (unavailable) return <>
      {failure}
      {params.address && isAddress(params.address) && isSupportedChain(chainId) &&
        <VaultAllowanceRecovery chainId={chainId} vault={params.address} />}
    </>
    if (loadingProtocols.includes(protocol)) return <Skeleton className="h-64 w-full" />
    return <Alert><AlertDescription>This {protocols[protocol].name} vault is not listed on {chainName(chainId)}.</AlertDescription></Alert>
  }
  const oracle = protocol === 'spark' && SPARK_SAVINGS[chainId]?.find((v) => v.address === row.address)?.oracle
  const bridged = row.kind === 'Bridged sUSDS'
  return (
    <div className="space-y-4">
      <PageHeader
        title={<span className="flex items-center gap-2"><TokenIcon token={asMeta(row.asset, row.chainId)} className="size-7" />{row.name}</span>}
        meta={<><ProtocolBadge protocol={row.protocol} /><Badge variant="outline" className="h-5 text-[11px]">{row.kind}</Badge><ChainBadge chainId={row.chainId} /><AddressLink chainId={row.chainId} address={row.address} /></>}
        actions={<a href={protocols[row.protocol].site} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">Open in {protocols[row.protocol].name} <ExternalLink className="size-3" /></a>}
      />
      {unavailable && failure}
      <Alert><AlertDescription>Source · {oracle ? 'On-chain · Spark Savings and SSR Oracle (USD estimate at par)' : sources[protocol]}</AlertDescription></Alert>
      <StatGrid>
        <Stat label={bridged ? 'Bridged value' : 'Total deposits'} value={fmt.usd(row.tvlUsd)} sub={row.totalAssets != null ? `${fmt.amount(row.totalAssets, row.asset?.decimals)} ${row.asset?.symbol ?? ''}` : undefined} />
        <Stat label="APY" value={<Apy value={row.apy} className="text-success" />} />
        <Stat label="Performance fee" value={row.fee == null ? '—' : fmt.limit(row.fee)} />
        <Stat label="Curator" value={row.curator?.name ?? '—'} />
      </StatGrid>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Section title="Parameters">
          <Card className="py-0"><CardContent className="px-3 py-1">
            <Param label="Protocol" value={protocols[row.protocol].name} />
            <Param label="Type" value={protocol === 'aave' || bridged ? row.kind : `${row.kind} (ERC-4626)`} />
            {row.incentives?.map((r) => <Param key={r.symbol} label="Reward rate" value={`${r.symbol} · ${fmt.pct(r.apy)}`} />)}
            {row.asset && <Param label="Asset" value={<AddressLink chainId={row.chainId} address={row.asset.address} label={row.asset.symbol ?? undefined} />} />}
            {oracle && <Param label="SSR Oracle" value={<AddressLink chainId={chainId} address={oracle} />} />}
            <Param label={bridged ? 'Token' : 'Vault'} value={<AddressLink chainId={row.chainId} address={row.address} label={row.symbol} />} />
            {row.kind === 'Euler EVK' && row.asset && <EulerParams chainId={chainId} vault={row.address} {...row.asset} />}
          </CardContent></Card>
        </Section>
        {bridged ? <Alert><AlertDescription>Bridged sUSDS is an ERC-20. Deposits and withdrawals via PSM3 are unsupported here.</AlertDescription></Alert>
          : !vaultActionsEnabled(protocol, chainId, row.address) ? <div className="space-y-2">
            <Alert><AlertDescription>Read-only · Transactions have not been verified for this vault. Existing allowances can be revoked.</AlertDescription></Alert>
            <VaultAllowanceRecovery key={row.key} chainId={chainId} vault={row.address} />
          </div>
          : <EarnActionPanel key={row.key} row={row} />}
      </div>
    </div>
  )
}
