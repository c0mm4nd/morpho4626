import { ExternalLink } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { formatUnits, isHex, parseAbi, type Address } from 'viem'
import { useReadContracts } from 'wagmi'
import { RangeToggle, TimeSeriesChart, type Point } from '@/components/charts/TimeSeriesChart'
import { Param } from '@/components/blue/MarketInsights'
import { AddressLink, Section } from '@/components/data/display'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { fmt } from '@/lib/format'
import { useCuratorDetails, usePendingGovernance, useVaultHistory, useWithdrawalOptions } from '@/lib/morpho-api/details'
import type { ApiVault, GovernanceAction, HistoryLookback, VaultVersion } from '@/lib/morpho-api/rest'
import type { TokenMeta } from '@/lib/morpho-api/onchain'

export function VaultHistory({ chainId, vault, version, asset }: { chainId: number; vault: Address; version?: VaultVersion; asset?: TokenMeta }) {
  const [lookback, setLookback] = useState<HistoryLookback>('thirty_days')
  const history = useVaultHistory(version, chainId, vault, lookback)
  const decimals = asset?.decimals ?? 18
  const points = useMemo<Point[] | undefined>(() => history.data?.map((p) => ({
    t: p.timestamp,
    apy: p.apy ?? null,
    tvl: p.totalAssets != null ? Number(formatUnits(p.totalAssets, decimals)) : null,
    liquidity: p.liquidity != null ? Number(formatUnits(p.liquidity, decimals)) : null,
  })), [history.data, decimals])
  const symbol = asset?.symbol ?? ''

  return (
    <Section title="History" actions={<RangeToggle value={lookback} onChange={setLookback} />}>
      <div className="grid gap-3 xl:grid-cols-2 [&>*]:min-w-0">
        <TimeSeriesChart title="Realized APY (net of fees)" data={points} lookback={lookback} loading={history.isFetching}
          series={[{ key: 'apy', label: 'APY', slot: 1 }]} format={(v) => fmt.pct(v)} axisFormat={(v) => fmt.pct(v, 1)} />
        <TimeSeriesChart title={`Deposits & liquidity (${symbol})`} data={points} lookback={lookback} loading={history.isFetching}
          series={[{ key: 'tvl', label: 'Total deposits', slot: 1 }, { key: 'liquidity', label: 'Withdrawable', slot: 2 }]}
          format={(v) => fmt.num(v)} axisFormat={(v) => fmt.num(v, 1)} />
      </div>
    </Section>
  )
}

const metaMorphoAbi = parseAbi(['function timelock() view returns (uint256)', 'function skimRecipient() view returns (address)'])

const duration = (seconds: number) => (seconds >= 86_400 ? `${(seconds / 86_400).toFixed(seconds % 86_400 ? 1 : 0)} days` : `${(seconds / 3600).toFixed(1)} hours`)

export function VaultGovernance({ chainId, vault, meta, asset }: { chainId: number; vault: Address; meta?: ApiVault; asset?: TokenMeta }) {
  const version = meta?.version
  const curator = useCuratorDetails(chainId, meta?.curator)
  const pending = usePendingGovernance(version, chainId, vault)
  const onchain = useReadContracts({
    contracts: version === 'v1' ? [
      { chainId, address: vault, abi: metaMorphoAbi, functionName: 'timelock' },
      { chainId, address: vault, abi: metaMorphoAbi, functionName: 'skimRecipient' },
    ] : [],
    query: { enabled: version === 'v1', staleTime: 5 * 60_000 },
  })
  const timelock = onchain.data?.[0]?.status === 'success' ? Number(onchain.data[0].result) : undefined
  const role = (address: Address | null | undefined) => (address ? <AddressLink chainId={chainId} address={address} /> : '—')

  return (
    <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
      <Section title="Curator & roles">
        <div className="rounded-md border bg-card px-3 py-1">
          {curator.data && (
            <div className="flex items-center justify-between gap-3 border-b border-dashed py-2 text-xs">
              <span className="inline-flex items-center gap-2 font-medium">
                {curator.data.logo_uri && <img src={curator.data.logo_uri} alt="" className="size-5 rounded-full" />}
                {curator.data.name}
              </span>
              <span className="flex gap-2">
                {curator.data.socials?.map((social) => (
                  <a key={social.url} href={social.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                    {social.type === 'twitter' ? 'X' : 'Website'} <ExternalLink className="size-3" />
                  </a>
                ))}
              </span>
            </div>
          )}
          <Param label="Owner" value={role(meta?.owner)} />
          <Param label="Curator" value={role(meta?.curator)} />
          {version === 'v1' && <Param label="Guardian" value={role(meta?.guardian)} hint="Can revoke pending timelocked changes" />}
          <Param label="Performance fee" value={`${fmt.wadPct(meta?.performanceFee ?? 0n, 1)}`} />
          <Param label="Fee recipient" value={role(meta?.performanceFeeRecipient)} />
          {version === 'v2' && <Param label="Management fee" value={fmt.wadPct(meta?.managementFee ?? 0n, 2)} />}
          {version === 'v1' && <Param label="Timelock" value={timelock == null ? '—' : duration(timelock)} hint="Delay before cap increases, market additions and role changes take effect" />}
          {version === 'v2' && <Param label="Timelock" value="Per function (Vault V2)" />}
        </div>
      </Section>
      <Section title="Pending governance">
        <div className="overflow-hidden rounded-md border bg-card">
          {pending.isLoading ? <p className="p-3 text-xs text-muted-foreground">Loading…</p>
            : !pending.data?.length ? <p className="p-3 text-xs text-muted-foreground">No pending timelocked actions.</p>
            : (
              <Table className="text-xs">
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    {['Action', 'Details', 'Executable'].map((h) => <TableHead key={h} className="h-8 px-3 text-[11px] uppercase text-muted-foreground">{h}</TableHead>)}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pending.data.map((action, i) => (
                    <TableRow key={`${action.submitted_transaction_hash}-${i}`} className="hover:bg-transparent">
                      <TableCell className="px-3"><Badge variant="outline" className="h-5 font-mono text-[10px]">{action.action_type}</Badge></TableCell>
                      <TableCell className="px-3"><GovernanceDetails chainId={chainId} action={action} asset={asset} /></TableCell>
                      <TableCell className="num px-3 text-muted-foreground">{executable(action.executable_at_timestamp)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
        </div>
      </Section>
    </div>
  )
}

function executable(timestamp: number | null | undefined) {
  if (!timestamp) return '—'
  const delta = timestamp - Date.now() / 1000
  if (delta <= 0) return 'now'
  return `in ${duration(delta)}`
}

/** Renders the parameters the Read API returns for a pending action; market ids link to the market page. */
function GovernanceDetails({ chainId, action, asset }: { chainId: number; action: GovernanceAction; asset?: TokenMeta }) {
  const entries = Object.entries(action.parameters ?? {})
  if (entries.length === 0) return <span className="text-muted-foreground">—</span>
  return (
    <span className="flex flex-col gap-0.5">
      {entries.slice(0, 3).map(([key, value]) => {
        const text = String(value)
        let rendered: ReactNode = <span className="font-mono">{text.length > 24 ? `${text.slice(0, 10)}…${text.slice(-6)}` : text}</span>
        if (key === 'market_id' && isHex(text)) rendered = <Link to={`/markets/${chainId}/${text}`} className="font-mono text-primary hover:underline">{text.slice(0, 10)}…</Link>
        else if (/cap|assets|amount/.test(key) && /^\d+$/.test(text) && asset) rendered = <span className="num">{fmt.amount(BigInt(text), asset.decimals)} {asset.symbol}</span>
        else if (/fee|rate/.test(key) && /^\d+$/.test(text)) rendered = <span className="num">{fmt.wadPct(BigInt(text), 2)}</span>
        return <span key={key}><span className="text-muted-foreground">{key.replace(/_/g, ' ')}: </span>{rendered}</span>
      })}
    </span>
  )
}

export function VaultWithdrawals({ chainId, vault, version, asset }: { chainId: number; vault: Address; version?: VaultVersion; asset?: TokenMeta }) {
  const options = useWithdrawalOptions(version, chainId, vault)
  if (version !== 'v2' || !options.data) return null
  const amount = (v: bigint | null | undefined) => (v == null ? '—' : `${fmt.amount(v, asset?.decimals)} ${asset?.symbol ?? ''}`)
  return (
    <Section title="Withdrawal options">
      <div className="space-y-2">
        <div className="rounded-md border bg-card px-3 py-1">
          <Param label="Instant (liquidity adapter)" value={amount(options.data.liquidity_adapter_available_assets)} hint="Withdrawable right now without forcing deallocation" />
          <Param label="Idle in vault" value={amount(options.data.idle_assets)} />
        </div>
        {!!options.data.adapter_penalties?.length && (
          <div className="overflow-hidden rounded-md border bg-card">
            <Table className="text-xs">
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  {['Adapter', 'Kind', 'Force-deallocatable', 'Penalty'].map((h, i) => <TableHead key={h} className={`h-8 px-3 text-[11px] uppercase text-muted-foreground ${i >= 2 ? 'text-right' : ''}`}>{h}</TableHead>)}
                </TableRow>
              </TableHeader>
              <TableBody className="num">
                {options.data.adapter_penalties.map((adapter) => (
                  <TableRow key={adapter.adapter_address} className="hover:bg-transparent">
                    <TableCell className="px-3"><AddressLink chainId={chainId} address={adapter.adapter_address} /></TableCell>
                    <TableCell className="px-3 font-mono text-[11px]">{adapter.adapter_kind}</TableCell>
                    <TableCell className="px-3 text-right">{amount(adapter.force_deallocatable_assets)}</TableCell>
                    <TableCell className="px-3 text-right">{fmt.wadPct(adapter.penalty_rate_wad, 2)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <p className="text-[11px] text-muted-foreground">Beyond instant liquidity, Vault V2 lets anyone force-deallocate from an adapter by paying its penalty.</p>
      </div>
    </Section>
  )
}
