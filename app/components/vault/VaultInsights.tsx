import { CuratorIcon } from '@/components/data/icons'
import { ExternalLink } from 'lucide-react'
import { isFirstLoad } from '@/lib/query'
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { vaultV2Abi } from '@morpho-org/blue-sdk-viem'
import { decodeAbiParameters, formatUnits, isAddress, isHex, parseAbi, toFunctionSelector, zeroAddress, type Address, type Hex } from 'viem'
import { buildMarketId } from '../../../sdk/morphoBundlerOfficial.js'
import { useReadContracts } from 'wagmi'
import { amountAxis, percentAxis, RangeToggle, TimeSeriesChart, type Point } from '@/components/charts/TimeSeriesChart'
import { Param } from '@/components/blue/MarketInsights'
import { AddressLink, Section } from '@/components/data/display'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { fmt } from '@/lib/format'
import { useCuratorDetails, usePendingGovernance, useVaultHistory, useWithdrawalOptions } from '@/lib/morpho-api/details'
import type { ApiVault, GovernanceAction, HistoryLookback, VaultVersion } from '@/lib/morpho-api/rest'
import type { TokenMeta } from '@/lib/morpho-api/onchain'

export function VaultHistory({ chainId, vault, version, asset, assetFailed = false, onRetryAsset }: {
  chainId: number; vault: Address; version?: VaultVersion; asset?: TokenMeta; assetFailed?: boolean; onRetryAsset?: () => void
}) {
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
        <TimeSeriesChart title="Realized APY (net of fees)" data={points} lookback={lookback} loading={history.isFetching} error={history.apyError} onRetry={history.retry}
          series={[{ key: 'apy', label: 'APY', slot: 1 }]} format={(v) => fmt.pct(v)} axisFormat={percentAxis} />
        <TimeSeriesChart title={`Deposits & liquidity (${symbol})`} data={asset ? points : undefined} lookback={lookback} loading={history.isFetching || (!asset && !assetFailed)}
          error={history.stateError || (!asset && assetFailed)} errorText={!asset && assetFailed ? 'Could not read the asset’s decimals.' : undefined}
          onRetry={!asset && assetFailed ? onRetryAsset : history.retry}
          series={[{ key: 'tvl', label: 'Total deposits', slot: 1 }, { key: 'liquidity', label: 'Withdrawable', slot: 2 }]}
          format={(v) => fmt.num(v)} axisFormat={amountAxis} />
      </div>
    </Section>
  )
}

const metaMorphoAbi = parseAbi(['function timelock() view returns (uint256)', 'function skimRecipient() view returns (address)'])

const SECONDS_PER_YEAR = 31_536_000n
/** Vault V2 charges its management fee per second (WAD); annualize it for display. */
export const annualManagementFee = (perSecondWad: bigint | null | undefined) => (perSecondWad == null ? null : perSecondWad * SECONDS_PER_YEAR)

/** Every Vault V2 curator function that goes through submit() → timelock, in display order. */
const v2TimelockedFunctions = [
  ['Increase absolute cap', 'increaseAbsoluteCap(bytes,uint256)'],
  ['Increase relative cap', 'increaseRelativeCap(bytes,uint256)'],
  ['Add adapter', 'addAdapter(address)'],
  ['Remove adapter', 'removeAdapter(address)'],
  ['Set allocator', 'setIsAllocator(address,bool)'],
  ['Adapter registry', 'setAdapterRegistry(address)'],
  ['Performance fee', 'setPerformanceFee(uint256)'],
  ['Management fee', 'setManagementFee(uint256)'],
  ['Performance fee recipient', 'setPerformanceFeeRecipient(address)'],
  ['Management fee recipient', 'setManagementFeeRecipient(address)'],
  ['Force-deallocate penalty', 'setForceDeallocatePenalty(address,uint256)'],
  ['Receive-shares gate', 'setReceiveSharesGate(address)'],
  ['Send-shares gate', 'setSendSharesGate(address)'],
  ['Receive-assets gate', 'setReceiveAssetsGate(address)'],
  ['Send-assets gate', 'setSendAssetsGate(address)'],
  ['Increase timelock', 'increaseTimelock(bytes4,uint256)'],
  ['Decrease timelock', 'decreaseTimelock(bytes4,uint256)'],
  ['Abdicate', 'abdicate(bytes4)'],
] as const

const duration = (seconds: number) => (seconds === 0 ? 'none'
  : seconds >= 86_400 ? `${(seconds / 86_400).toFixed(seconds % 86_400 ? 1 : 0)} days`
  : seconds >= 3600 ? `${(seconds / 3600).toFixed(1)} hours` : `${Math.round(seconds / 60)} min`)

/**
 * Effective fees: Vault V2 reads the contract and falls back to the indexed values when the RPC fails;
 * MetaMorpho V1 uses the (already on-chain-resolved) vault metadata.
 */
export function useVaultFees(chainId: number, vault: Address, version: VaultVersion | undefined, meta?: ApiVault) {
  const reads = useReadContracts({
    contracts: version === 'v2' ? [
      { chainId, address: vault, abi: vaultV2Abi, functionName: 'performanceFee' },
      { chainId, address: vault, abi: vaultV2Abi, functionName: 'managementFee' },
      { chainId, address: vault, abi: vaultV2Abi, functionName: 'performanceFeeRecipient' },
      { chainId, address: vault, abi: vaultV2Abi, functionName: 'managementFeeRecipient' },
    ] : [],
    query: { enabled: version === 'v2', staleTime: 5 * 60_000 },
  })
  const at = <T,>(i: number) => (reads.data?.[i]?.status === 'success' ? (reads.data[i]!.result as T) : undefined)
  return {
    performanceFee: at<bigint>(0) ?? meta?.performanceFee ?? undefined,
    managementFeeAnnual: annualManagementFee(at<bigint>(1) ?? meta?.managementFee),
    performanceFeeRecipient: at<Address>(2) ?? meta?.performanceFeeRecipient ?? undefined,
    managementFeeRecipient: at<Address>(3) ?? meta?.managementFeeRecipient ?? undefined,
  }
}

export function VaultGovernance({ chainId, vault, meta, asset }: { chainId: number; vault: Address; meta?: ApiVault; asset?: TokenMeta }) {
  const version = meta?.version
  const curator = useCuratorDetails(chainId, meta?.curator)
  const pending = usePendingGovernance(version, chainId, vault)
  const fees = useVaultFees(chainId, vault, version, meta)
  const v1Timelock = useReadContracts({
    contracts: version === 'v1' ? [{ chainId, address: vault, abi: metaMorphoAbi, functionName: 'timelock' } as const] : [],
    query: { enabled: version === 'v1', staleTime: 5 * 60_000 },
  })
  const v2Timelocks = useReadContracts({
    contracts: version === 'v2'
      ? v2TimelockedFunctions.map(([, signature]) => ({ chainId, address: vault, abi: vaultV2Abi, functionName: 'timelock', args: [toFunctionSelector(`function ${signature}`)] } as const))
      : [],
    query: { enabled: version === 'v2', staleTime: 5 * 60_000 },
  })
  const timelocks = (version === 'v1' ? v1Timelock.data : v2Timelocks.data)?.map((r) => (r.status === 'success' ? Number(r.result) : undefined)) ?? []
  const role = (address: Address | null | undefined) => (address && address !== zeroAddress ? <AddressLink chainId={chainId} address={address} /> : '—')
  const performanceFee = fees.performanceFee

  return (
    <div className="space-y-4">
      <Section title="Curator & roles">
        <div className="grid items-start gap-2 lg:grid-cols-2 [&>*]:min-w-0">
        <div className="rounded-md border bg-card px-3 py-1">
          {curator.data && (
            <div className="flex items-center justify-between gap-3 border-b border-dashed py-2 text-xs">
              <span className="inline-flex items-center gap-2 font-medium">
                {curator.data.logo_uri && <CuratorIcon src={curator.data.logo_uri} name={curator.data.name} />}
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
          <Param label="Performance fee" value={performanceFee == null ? '—' : fmt.wadPct(performanceFee, 1)} hint="Share of generated interest" />
          <Param label="Performance fee recipient" value={role(fees.performanceFeeRecipient)} />
          {version === 'v2' && <Param label="Management fee" value={fees.managementFeeAnnual == null ? '—' : `${fmt.wadPct(fees.managementFeeAnnual, 2)} / yr`} hint="Charged per second on total assets; shown annualized" />}
          {version === 'v2' && <Param label="Management fee recipient" value={role(fees.managementFeeRecipient)} />}
          {version === 'v1' && <Param label="Timelock" value={timelocks[0] == null ? '—' : duration(timelocks[0])} hint="Delay before cap increases, market additions and role changes take effect" />}
        </div>
        {version === 'v2' && (
          <div className="rounded-md border bg-card px-3 py-1">
            <p className="pt-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Timelocks</p>
            {v2TimelockedFunctions.map(([label, signature], i) => (
              <Param
                key={label}
                label={label}
                // submit() times a decreaseTimelock by the *target* function's current timelock, not its own slot.
                value={signature.startsWith('decreaseTimelock') ? 'equals the target function’s timelock' : timelocks[i] == null ? '—' : duration(timelocks[i]!)}
              />
            ))}
          </div>
        )}
        </div>
      </Section>
      <Section title="Pending governance">
        <div className="overflow-hidden rounded-md border bg-card">
          {!version ? <p className="p-3 text-xs text-destructive">Could not determine the vault type; pending actions are unknown.</p>
            : isFirstLoad(pending) ? <p className="p-3 text-xs text-muted-foreground">Loading…</p>
            : pending.isError ? <p className="p-3 text-xs text-destructive">Could not load pending governance actions; they may exist. Retry later or check the vault on-chain.</p>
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
                      <TableCell className="px-3 whitespace-normal break-words"><GovernanceDetails chainId={chainId} action={action} asset={asset} /></TableCell>
                      <TableCell className="num px-3 whitespace-nowrap text-muted-foreground">{executable(action.executable_at_timestamp)}</TableCell>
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

const marketParamsTuple = {
  type: 'tuple',
  components: [
    { name: 'loanToken', type: 'address' }, { name: 'collateralToken', type: 'address' }, { name: 'oracle', type: 'address' },
    { name: 'irm', type: 'address' }, { name: 'lltv', type: 'uint256' },
  ],
} as const

/**
 * Vault V2 cap ids: abi.encode(tag, adapter-or-token) or, for Blue market caps,
 * abi.encode("this/marketParams", adapter, marketParams) — the latter resolves to a concrete market id.
 */
function decodeIdData(data: string): { tag: string; target?: Address; marketId?: Hex } | null {
  if (!isHex(data)) return null
  try {
    const [tag] = decodeAbiParameters([{ type: 'string' }], data)
    if (tag === 'this/marketParams') {
      const [, adapter, params] = decodeAbiParameters([{ type: 'string' }, { type: 'address' }, marketParamsTuple], data)
      return { tag, target: adapter, marketId: buildMarketId(params) }
    }
    const [, target] = decodeAbiParameters([{ type: 'string' }, { type: 'address' }], data)
    return { tag, target }
  } catch {
    return null
  }
}

/** Renders the parameters the Read API returns for a pending action; market ids link to the market page. */
function GovernanceDetails({ chainId, action, asset }: { chainId: number; action: GovernanceAction; asset?: TokenMeta }) {
  const entries = Object.entries(action.parameters ?? {})
  if (entries.length === 0) return <span className="text-muted-foreground">—</span>
  return (
    <span className="flex flex-col gap-0.5">
      {entries.map(([key, value]) => {
        const text = String(value)
        const label = key.replace(/_wad$/, '').replace(/_/g, ' ')
        let rendered: ReactNode = <span className="font-mono">{text.length > 24 ? `${text.slice(0, 10)}…${text.slice(-6)}` : text}</span>
        if (key === 'market_id' && isHex(text)) {
          rendered = <Link to={`/markets/${chainId}/${text}`} className="font-mono text-primary hover:underline">{text.slice(0, 10)}…</Link>
        } else if (key === 'id_data') {
          const id = decodeIdData(text)
          if (id) {
            rendered = (
              <span>
                {id.tag}
                {id.marketId
                  ? <> · market <Link to={`/markets/${chainId}/${id.marketId}`} className="font-mono text-primary hover:underline">{id.marketId.slice(0, 10)}…</Link> via <AddressLink chainId={chainId} address={id.target!} /></>
                  : id.target && <> · <AddressLink chainId={chainId} address={id.target} /></>}
              </span>
            )
          }
        } else if (/_wad$/.test(key) && /^\d+$/.test(text)) {
          // WAD-scaled ratios: relative caps, fees, penalties.
          rendered = <span className="num">{fmt.wadPct(BigInt(text), 2)}</span>
        } else if (/cap|assets|amount/.test(key) && /^\d+$/.test(text) && asset) {
          rendered = <span className="num">{fmt.amount(BigInt(text), asset.decimals)} {asset.symbol}</span>
        } else if (isAddress(text)) {
          rendered = <AddressLink chainId={chainId} address={text} />
        }
        return <span key={key}><span className="text-muted-foreground">{label}: </span>{rendered}</span>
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
