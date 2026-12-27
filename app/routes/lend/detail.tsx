import { ChainBadge } from '@/components/filters/NetworkSelect'
import { marketActionsEnabled } from '@/lib/protocols/verified'
import { vault as fluidVault } from '@/lib/leverage/fluid/route'
import { useLeverageWallet } from '@/lib/leverage/useLeverageWallet'
import { markets, weth, usdc } from '@/lib/leverage/pool/route'
import { MarketAllowanceRecovery, PoolAllowanceRecovery } from '@/components/tx/AllowanceRecovery'
import { isSupportedChain } from '@/lib/wagmi'
import { LendingActionPanel, readOnlyReason } from '@/components/protocols/LendingActionPanel'
import { PoolActionPanel } from '@/components/protocols/PoolActionPanel'
import { ProtocolParams, ReadFailure } from '@/components/protocols/Parameters'
import { address, numeric, parseEach } from '@/lib/protocols/parse'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { useMemo } from 'react'
import { dv } from '@/lib/leverage/euler/route'
import { Link, useParams } from 'react-router'
import { formatUnits } from 'viem'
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

export function LendDetail() {
  const params = useParams()
  const protocol = params.protocol as ProtocolId
  const chainId = Number(params.chainId)
  const parts = (params['*'] ?? '').split('/').filter(Boolean)
  const chains = useMemo(() => [chainId], [chainId])
  const { rows, loadingProtocols, failed, partial, retry } = useLendingRows(chains, protocol)
  if (!protocolIds.includes(protocol)) return <Alert variant="destructive"><AlertDescription>Unknown protocol “{params.protocol}”.</AlertDescription></Alert>
  const key = keyFrom(protocol, chainId, parts)
  const row = rows.find((r) => r.key === key)
  const unavailable = failed.some((f) => f.protocol === protocol) || partial.some((f) => f.protocol === protocol)
  const failure = <ReadFailure protocol={protocol} chainId={chainId} retry={() => retry(protocol, chains)} />

  if (!row) {
    if (unavailable) return <>
      {failure}
      {(protocol === 'spark' || protocol === 'aave') && isSupportedChain(chainId)
        ? <PoolAllowanceRecovery chainId={chainId} protocol={protocol} parts={parts} />
        : <p>Allowance recovery is unavailable because the directory could not verify this market.</p>}
    </>
    if (loadingProtocols.includes(protocol)) return <Skeleton className="h-64 w-full" />
    return <Alert><AlertDescription>This {protocols[protocol].name} market is not listed on {chainName(chainId)}.</AlertDescription></Alert>
  }
  return <>{unavailable && failure}<LendDetailView row={row} /></>
}

const sources = {
  morpho: 'Morpho API and on-chain reads',
  aave: 'AaveKit V3 API',
  spark: 'On-chain · SparkLend Pool, PoolDataProvider, underlying balance at aToken, Oracle and rate strategy',
  lista: 'Lista API (listing and rates) · Moolah and market oracle on-chain (balances, fee, loan floor and fallback USD price)',
  fluid: 'Fluid V2 borrowing API',
  euler: 'Euler Data API V3 · EVK vault and collateral snapshots',
}

function LeverageEntry({ protocol }: { protocol: 'fluid' | 'aave' | 'spark' }) {
  const { routes, reason } = useLeverageWallet(true)
  if (!routes[protocol]) return (
    <p className="text-xs text-muted-foreground">
      {protocol === 'aave' ? 'Opening and full exit require an atomic wallet.' : 'Leverage requires an atomic wallet.'} {reason}
    </p>
  )
  return (
    <Link className="text-xs text-primary hover:underline" to={`/leverage?chain=1&market=${protocol}`}>
      {routes.partialOnly ? 'Partially deleverage WETH / USDC' : protocol === 'fluid' ? 'Leverage an existing NFT' : 'Leverage WETH / USDC'} →
    </Link>
  )
}

function LendDetailView({ row }: { row: LendingRow }) {
  const enabled = marketActionsEnabled(row.protocol, row.chainId)
  const loan = asMeta(row.loan, row.chainId)
  const collateral = asMeta(row.collateral, row.chainId)
  const type = row.fluid ? 'Isolated vault · health per NFT'
    : row.protocol === 'euler' ? 'EVK liability vault · health per EVC sub-account'
    : row.kind === 'pool' ? 'Shared pool · health per pool account' : 'Isolated (one collateral, one loan asset)'
  const title = row.kind === 'pool' ? `${row.loan?.symbol ?? 'Asset'} · ${row.venue ?? protocols[row.protocol].name}` : `${row.collateral?.symbol ?? '?'} / ${row.loan?.symbol ?? '?'}`
  return (
    <div className="space-y-4">
      <PageHeader
        title={<span className="flex items-center gap-2"><span className="flex -space-x-1.5">{collateral && <TokenIcon token={collateral} className="size-7" />}<TokenIcon token={loan} className="size-7" /></span>{title}</span>}
        meta={<><ProtocolBadge protocol={row.protocol} /><ChainBadge chainId={row.chainId} />{row.flags?.map((f) => <Badge key={f} variant="outline" className="h-5 text-[11px] text-warning">{f}</Badge>)}</>}
        actions={<a href={protocols[row.protocol].site} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">Open in {protocols[row.protocol].name} <ExternalLink className="size-3" /></a>}
      />
      <Alert><AlertDescription>{(!enabled || readOnlyReason(row)) && 'Read-only · '}Source · {sources[row.protocol]}</AlertDescription></Alert>
      {row.protocol === 'lista' && <p className="text-xs text-muted-foreground">Leverage not supported yet. Lista cannot enforce full debt settlement at execution through a verified contract path.</p>}
      {(row.protocol === 'aave' || row.protocol === 'spark') && row.chainId === 1 &&
        markets[row.protocol].pool.toLowerCase() === row.pool?.toLowerCase() &&
        [weth, usdc].some(token => token.toLowerCase() === row.loan?.address.toLowerCase()) &&
        <LeverageEntry protocol={row.protocol} />}
      {row.protocol === 'fluid' && row.chainId === 1 && row.fluid?.address.toLowerCase() === fluidVault.toLowerCase() &&
        <LeverageEntry protocol="fluid" />}
      {row.protocol === 'euler' && row.chainId === 1 && row.key.split(':')[2]?.toLowerCase() === dv.toLowerCase() &&
        <Link className="text-xs text-primary hover:underline" to="/leverage?chain=1&market=euler">Leverage eWETH-2 / eUSDC-2 →</Link>}
      <StatGrid>
        <Stat label="Total supply" value={row.supplyUsd == null ? '—' : fmt.usd(row.supplyUsd)} sub={row.supplyAssets != null ? `${fmt.amount(row.supplyAssets, row.loan?.decimals)} ${row.loan?.symbol ?? ''}` : undefined} />
        <Stat label="Total borrow" value={fmt.usd(row.borrowUsd)} sub={row.borrowAssets != null ? `${fmt.amount(row.borrowAssets, row.loan?.decimals)} ${row.loan?.symbol ?? ''}` : undefined} />
        <Stat label="Liquidity" value={fmt.usd(row.liquidityUsd)}
          sub={row.protocol === 'spark' && row.liquidityAssets != null && row.loan ? `${formatUnits(row.liquidityAssets, row.loan.decimals)} ${row.loan.symbol}` : undefined} />
        <Stat label="Utilization" value={row.protocol === 'spark' ? fmt.pct(row.utilization, 4) : <Utilization value={row.utilization} />} />
        <Stat label={row.fluid ? 'Collateral supply rate' : 'Supply APY'} value={<Apy value={row.supplyApy} className="text-success" />} />
        <Stat label={row.fluid ? 'Borrow rate' : 'Borrow APY'} value={<Apy value={row.borrowApy} />} />
      </StatGrid>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Section title="Parameters">
          <Card className="py-0"><CardContent className="px-3 py-1">
            <Param label="Protocol" value={protocols[row.protocol].name} />
            <Param label="Type" value={type} />
            {row.kind === 'pool' && <Param label={row.protocol === 'euler' ? 'Vault' : 'Pool'} value={<AddressLink chainId={row.chainId} address={row.key.split(':')[2]!} />} />}
            {row.fluid && <Param label="Vault" value={<AddressLink chainId={row.chainId} address={row.fluid.address} />} />}
            {row.aave && <Param label="aToken" value={<AddressLink chainId={row.chainId} address={row.aave.aToken.address} label={row.aave.aToken.symbol} />} />}
            {row.venue && <Param label="Venue" value={row.venue} />}
            {row.loan && <Param label="Loan asset" value={<AddressLink chainId={row.chainId} address={row.loan.address} label={row.loan.symbol ?? undefined} />} />}
            {row.collateral && <Param label="Collateral" value={<AddressLink chainId={row.chainId} address={row.collateral.address} label={row.collateral.symbol ?? undefined} />} />}
            {!row.fluid && row.kind === 'isolated' && row.lltv != null && <Param label="Liquidation LTV" value={fmt.limit(row.lltvWad ?? row.lltv)} />}
            {!row.fluid && row.maxLtv != null && <Param label={row.kind === 'pool' ? 'Max LTV as collateral' : 'Max LTV'} value={fmt.limit(row.maxLtv)} />}
            {row.kind === 'pool' && row.lltv != null && <Param label="Liquidation threshold as collateral" value={fmt.limit(row.lltvWad ?? row.lltv)} />}
            <ProtocolParams row={row} />
          </CardContent></Card>
        </Section>
        {!enabled ? <div className="space-y-2">
          <p className="text-sm text-muted-foreground">Read-only · Transactions have not been verified for this market. Existing allowances can be revoked.</p>
          <MarketAllowanceRecovery key={row.key} row={row} />
        </div>
          : row.pool ? <PoolActionPanel key={row.key} row={row} /> : <LendingActionPanel key={row.key} row={row} />}
      </div>
      {row.protocol === 'euler' && <EulerCollaterals chainId={row.chainId} vault={row.key.split(':')[2]!} />}
    </div>
  )
}

const basisPoints = numeric.pipe(z.number().int().min(0).max(10000))
const collateralSchema = z.object({
  collateral: address, collateralSymbol: z.string(), assetSymbol: z.string(),
  // The collateral feed uses basis points, unlike V3 APYs (percent).
  borrowLTV: basisPoints, liquidationLTV: basisPoints,
})

/** Euler: each accepted collateral vault with its own borrow and liquidation LTV. */
function EulerCollaterals({ chainId, vault }: { chainId: number; vault: string }) {
  const query = useQuery({
    queryKey: ['euler', 'collaterals', chainId, vault],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${EULER_API}/evk/vaults/${chainId}/${vault}/collaterals`, { signal })
      if (!response.ok) throw new Error(`Euler API ${response.status}`)
      const { data } = z.object({ data: z.array(z.unknown()) }).parse(await response.json())
      const rows = parseEach(collateralSchema, data)
      return { rows, partial: rows.length !== data.length }
    },
    staleTime: 5 * 60_000,
  })
  return (
    <Section title="Accepted collateral">
      {query.data?.partial && <ReadFailure protocol="euler" chainId={chainId} retry={query.refetch} />}
      <div className="overflow-hidden rounded-md border bg-card">
        {query.isPending ? <Skeleton className="h-20 w-full" />
          : query.isError ? <ReadFailure protocol="euler" chainId={chainId} retry={query.refetch} />
          : !query.data.rows.length && !query.data.partial ? <p className="p-3 text-xs text-muted-foreground">No collateral accepted.</p>
          : (
            <Table>
              <TableHeader><TableRow className="text-[11px]"><TableHead className="h-7 px-3">Collateral vault</TableHead><TableHead className="h-7 px-3">Asset</TableHead><TableHead className="h-7 px-3 text-right">Borrow LTV</TableHead><TableHead className="h-7 px-3 text-right">Liquidation LTV</TableHead></TableRow></TableHeader>
              <TableBody className="num text-xs">
                {query.data.rows.filter((c) => c.liquidationLTV > 0).map((c) => (
                  <TableRow key={c.collateral}>
                    <TableCell className="px-3"><AddressLink chainId={chainId} address={c.collateral} label={c.collateralSymbol} /></TableCell>
                    <TableCell className="px-3">{c.assetSymbol}</TableCell>
                    <TableCell className="px-3 text-right">{fmt.limit(c.borrowLTV / 10_000)}</TableCell>
                    <TableCell className="px-3 text-right">{fmt.limit(c.liquidationLTV / 10_000)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
      </div>
    </Section>
  )
}
