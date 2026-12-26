import { MarketUtils, MathLib, type Market } from '@morpho-org/blue-sdk'
import { borrowApyOf, supplyApyOf } from '@/lib/blue/accrual'
import { useMemo, useState, type ReactNode } from 'react'
import { formatUnits, zeroAddress, type Hex } from 'viem'
import { IrmCurve } from '@/components/charts/IrmCurve'
import { amountAxis, percentAxis, RangeToggle, TimeSeriesChart, type Point } from '@/components/charts/TimeSeriesChart'
import { AddressLink, Section } from '@/components/data/display'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useOracleDetail, type OracleVault } from '@/lib/blue/useOracleDetail'
import { useOnchainTokens } from '@/lib/morpho-api/onchain'
import { fmt, oraclePrice, toUsd } from '@/lib/format'
import { useMarketApyAverages, useMarketHistory, useMarketLiquidityDetail, usePublicAllocatorVaults } from '@/lib/morpho-api/details'
import type { HistoryLookback } from '@/lib/morpho-api/rest'
import type { TokenMeta } from '@/lib/morpho-api/onchain'
import { formatPrice } from './MarketActionPanel'

type Tokens = { loan?: TokenMeta; collateral?: TokenMeta; loanPrice?: number; collateralPrice?: number }

export function Param({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-dashed py-1.5 text-xs last:border-0">
      <span className="text-muted-foreground" title={hint}>{label}</span>
      <span className="num truncate text-right">{value ?? '—'}</span>
    </div>
  )
}

export function MarketHistory({ chainId, marketId, tokens, tokenFailed = false, onRetryToken, idle = false }: {
  chainId: number; marketId: Hex; tokens: Tokens; tokenFailed?: boolean; onRetryToken?: () => void; idle?: boolean
}) {
  const [lookback, setLookback] = useState<HistoryLookback>('thirty_days')
  const history = useMarketHistory(chainId, marketId, lookback)
  const decimals = tokens.loan?.decimals ?? 18
  const points = useMemo<Point[] | undefined>(() => history.data?.map((p) => ({
    t: p.timestamp,
    supply: p.supplyAssets != null ? Number(formatUnits(p.supplyAssets, decimals)) : null,
    borrow: p.borrowAssets != null ? Number(formatUnits(p.borrowAssets, decimals)) : null,
    supplyApy: p.supplyApy ?? null,
    borrowApy: p.borrowApy ?? null,
    utilization: p.supplyAssets && p.borrowAssets != null && p.supplyAssets > 0n ? Number((p.borrowAssets * 10_000n) / p.supplyAssets) / 10_000 : null,
  })), [history.data, decimals])
  const symbol = tokens.loan?.symbol ?? ''
  const amount = (v: number) => fmt.num(v)

  return (
    <Section title="History" actions={<RangeToggle value={lookback} onChange={setLookback} />}>
      <div className="grid gap-3 xl:grid-cols-2 [&>*]:min-w-0">
        <TimeSeriesChart title={`Total supply & borrow (${symbol})`} data={tokens.loan ? points : undefined} lookback={lookback} loading={history.isFetching || (!tokens.loan && !tokenFailed)}
          error={history.stateError || (!tokens.loan && tokenFailed)} errorText={!tokens.loan && tokenFailed ? 'Could not read the loan token’s decimals.' : undefined}
          onRetry={!tokens.loan && tokenFailed ? onRetryToken : history.retry}
          series={[{ key: 'supply', label: 'Supply', slot: 1 }, { key: 'borrow', label: 'Borrow', slot: 2 }]} format={amount} axisFormat={amountAxis} />
        {!idle && <TimeSeriesChart title="Supply & borrow APY" data={points} lookback={lookback} loading={history.isFetching} error={history.apyError} onRetry={history.retry}
          series={[{ key: 'supplyApy', label: 'Supply APY', slot: 1 }, { key: 'borrowApy', label: 'Borrow APY', slot: 2 }]} format={(v) => fmt.pct(v)} axisFormat={percentAxis} />}
        {!idle && <TimeSeriesChart title="Utilization" kind="area" data={points} lookback={lookback} loading={history.isFetching} error={history.stateError} onRetry={history.retry}
          series={[{ key: 'utilization', label: 'Utilization', slot: 1 }]} format={(v) => fmt.pct(v, 1)} axisFormat={percentAxis} className="xl:col-span-2" height={160} />}
      </div>
    </Section>
  )
}

const windows = ['6h', '24h', '7d', '30d', '90d', '1y'] as const

export function MarketApyAverages({ chainId, marketId }: { chainId: number; marketId: Hex }) {
  const averages = useMarketApyAverages(chainId, marketId)
  return (
    <Section title="Realized APY">
      <div className="overflow-hidden rounded-md border bg-card">
        <Table className="text-xs">
          <TableHeader className="bg-muted/40">
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-8 px-3 text-[11px] uppercase text-muted-foreground">Window</TableHead>
              {windows.map((w) => <TableHead key={w} className="h-8 px-3 text-right text-[11px] uppercase text-muted-foreground">{w}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody className="num">
            {(['supply', 'borrow'] as const).map((side) => (
              <TableRow key={side} className="hover:bg-transparent">
                <TableCell className="px-3 text-muted-foreground">{side === 'supply' ? 'Supply' : 'Borrow'}</TableCell>
                {windows.map((w) => (
                  <TableCell key={w} className={`px-3 text-right ${side === 'supply' ? 'text-success' : ''}`}>
                    {fmt.pct(averages.data?.[`${side}_apy_averages`]?.[w])}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Section>
  )
}

export function MarketRisk({ chainId, marketId, market, tokens }: { chainId: number; marketId: Hex; market: Market; tokens: Tokens }) {
  // The latest indexed snapshot carries total collateral, which the Morpho contract does not track.
  const recent = useMarketHistory(chainId, marketId, 'one_day')
  const totalCollateral = recent.data?.at(-1)?.collateralAssets
  const liquidity = useMarketLiquidityDetail(chainId, marketId)
  const allocators = usePublicAllocatorVaults(chainId, marketId)
  const lif = MarketUtils.getLiquidationIncentiveFactor({ lltv: market.params.lltv })
  const loan = (v: bigint | undefined) => (v == null ? '—' : `${fmt.amount(v, tokens.loan?.decimals)} ${tokens.loan?.symbol ?? ''} · ${fmt.usd(toUsd(v, tokens.loan?.decimals, tokens.loanPrice))}`)
  const collateralValue = totalCollateral != null ? market.getCollateralValue(totalCollateral) : undefined
  const coverage = collateralValue != null && market.totalBorrowAssets > 0n ? MathLib.wDivDown(collateralValue, market.totalBorrowAssets) : undefined

  return (
    <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
      <Section title="Liquidation">
        {market.params.collateralToken === zeroAddress ? (
          <div className="rounded-md border bg-card px-3 py-1"><Param label="Liquidation" value="Not applicable (idle market: no collateral, no borrowing)" /></div>
        ) : (
        <div className="rounded-md border bg-card px-3 py-1">
          <Param label="LLTV" value={fmt.wadPct(market.params.lltv, 1)} hint="Positions become liquidatable above this loan-to-value" />
          <Param label="Liquidation incentive (LIF)" value={`${fmt.wad(lif, 4)}×`} hint="min(1.15, 1 / (0.3 × LLTV + 0.7))" />
          <Param label="Liquidation penalty" value={fmt.wadPct(lif - MathLib.WAD, 2)} hint="Bonus paid to liquidators on seized collateral" />
          <Param label="Max LTV (recommended)" value={fmt.wadPct(MathLib.wMulDown(market.params.lltv, 950000000000000000n), 1)} hint="95% of LLTV keeps a buffer against oracle moves" />
          <Param label="Oracle price" value={market.price == null ? '—' : `${formatPrice(oraclePrice(market.price, tokens.loan?.decimals, tokens.collateral?.decimals))} ${tokens.loan?.symbol ?? ''}/${tokens.collateral?.symbol ?? ''}`} />
          <Param label="Total collateral" value={totalCollateral == null ? '—' : `${fmt.amount(totalCollateral, tokens.collateral?.decimals)} ${tokens.collateral?.symbol ?? ''} · ${fmt.usd(toUsd(totalCollateral, tokens.collateral?.decimals, tokens.collateralPrice))}`} />
          <Param label="Collateral / debt" value={coverage == null ? '—' : `${fmt.wad(coverage)}×`} hint="Aggregate collateral value at the oracle price over total borrow" />
        </div>
        )}
      </Section>
      <Section title="Liquidity">
        <div className="rounded-md border bg-card px-3 py-1">
          <Param label="Available now" value={loan(liquidity.data?.market_liquidity ?? market.liquidity)} />
          <Param label="Reallocatable (public allocator)" value={loan(liquidity.data?.reallocatable_liquidity)} hint="Extra liquidity vaults can move into this market on demand" />
          {market.params.irm !== zeroAddress && <Param label="Borrow to reach 90% target" value={loan(liquidity.data?.borrow_amount_to_target_utilization ?? undefined)} />}
          <Param label="Total supply" value={loan(market.totalSupplyAssets)} />
          <Param label="Total borrow" value={loan(market.totalBorrowAssets)} />
        </div>
        {allocators.data && allocators.data.length > 0 && (
          <div className="mt-2 rounded-md border bg-card p-3 text-xs">
            <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Vaults able to reallocate here</p>
            <div className="flex flex-wrap gap-2">{allocators.data.map((v) => <AddressLink key={v.vault_address} chainId={chainId} address={v.vault_address} />)}</div>
          </div>
        )}
      </Section>
    </div>
  )
}

export function MarketOracle({ chainId, market, tokens }: { chainId: number; market: Market; tokens: Tokens }) {
  const { detail, isLoading, error: oracleError } = useOracleDetail(chainId, market.params.oracle)
  if (market.params.oracle === zeroAddress) {
    return <div className="rounded-md border bg-card px-3 py-1"><Param label="Oracle" value="None (idle market: no collateral, no borrowing)" /></div>
  }
  const now = Date.now() / 1000
  return (
    <div className="space-y-4">
      <div className="rounded-md border bg-card px-3 py-1">
        <Param label="Oracle" value={<AddressLink chainId={chainId} address={market.params.oracle} />} />
        <Param label="Type" value={isLoading ? '…' : oracleError && !detail ? 'Unknown (could not read)' : detail?.kind === 'chainlink-v2' ? <Badge variant="outline" className="h-4 px-1 text-[10px]">MorphoChainlinkOracleV2</Badge> : 'Custom oracle'} />
        <Param label="Price" value={market.price == null ? '—' : `${formatPrice(oraclePrice(market.price, tokens.loan?.decimals, tokens.collateral?.decimals))} ${tokens.loan?.symbol ?? ''} per ${tokens.collateral?.symbol ?? ''}`} />
        {detail?.kind === 'chainlink-v2' && detail.scaleFactor != null && <Param label="Scale factor" value={<span className="font-mono">{scaleLabel(detail.scaleFactor)}</span>} />}
      </div>
      {detail?.kind === 'chainlink-v2' && (detail.feeds.length > 0 || detail.vaults.length > 0) && (
        <div className="overflow-hidden rounded-md border bg-card">
          <Table className="text-xs">
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                {['Component', 'Source', 'Latest value', 'Updated', 'Address'].map((h, i) => (
                  <TableHead key={h} className={`h-8 px-3 text-[11px] uppercase text-muted-foreground ${i >= 2 && i < 4 ? 'text-right' : ''}`}>{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody className="num">
              {detail.feeds.map((feed) => {
                const age = feed.updatedAt ? now - feed.updatedAt : undefined
                return (
                  <TableRow key={feed.role} className="hover:bg-transparent">
                    <TableCell className="px-3 text-muted-foreground">{feed.role}</TableCell>
                    <TableCell className="px-3">{feed.description ?? 'Price feed'}</TableCell>
                    <TableCell className="px-3 text-right">{feed.answer != null && feed.decimals != null ? formatPrice(Number(formatUnits(feed.answer, feed.decimals))) : '—'}</TableCell>
                    <TableCell className={`px-3 text-right ${age != null && age > 86_400 ? 'text-warning' : ''}`}>{age == null ? '—' : age < 3600 ? `${Math.round(age / 60)}m ago` : `${(age / 3600).toFixed(1)}h ago`}</TableCell>
                    <TableCell className="px-3"><AddressLink chainId={chainId} address={feed.address} /></TableCell>
                  </TableRow>
                )
              })}
              {detail.vaults.map((vault) => (
                <TableRow key={vault.role} className="hover:bg-transparent">
                  <TableCell className="px-3 text-muted-foreground">{vault.role}</TableCell>
                  <TableCell className="px-3">ERC-4626 {vault.symbol ?? ''} conversion</TableCell>
                  <TableCell className="px-3 text-right" title={`convertToAssets(${vault.sample?.toString() ?? '?'})`}>
                    <VaultConversion chainId={chainId} vault={vault} />
                  </TableCell>
                  <TableCell className="px-3 text-right">on read</TableCell>
                  <TableCell className="px-3"><AddressLink chainId={chainId} address={vault.address} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Morpho Blue markets are immutable: the oracle, LLTV and IRM never change after creation. Feeds older than 24h are highlighted; check each feed's heartbeat before relying on it.
      </p>
    </div>
  )
}

export function MarketIrm({ chainId, market }: { chainId: number; market: Market }) {
  if (market.params.irm === zeroAddress) {
    return <div className="rounded-md border bg-card px-3 py-1"><Param label="IRM" value="None (idle market: supply earns no interest)" /></div>
  }
  return (
    <div className="space-y-3">
      <div className="rounded-md border bg-card p-2"><IrmCurve market={market} /></div>
      <div className="rounded-md border bg-card px-3 py-1">
        <Param label="IRM" value={<AddressLink chainId={chainId} address={market.params.irm} />} />
        <Param label="Rate at target (90%)" value={market.apyAtTarget != null ? `${fmt.pct(market.apyAtTarget)} APY` : '—'} hint="Adapts continuously: rises while utilization sits above 90%, falls below it" />
        <Param label="Borrow APY now" value={fmt.pct(borrowApyOf(market))} />
        <Param label="Supply APY now" value={fmt.pct(supplyApyOf(market))} />
        <Param label="Market fee" value={fmt.wadPct(market.fee, 1)} />
      </div>
    </div>
  )
}

/** Oracle scale factors are usually exact powers of ten; show them as 10^n. */
function scaleLabel(value: bigint) {
  const digits = value.toString()
  return /^10*$/.test(digits) ? `10^${digits.length - 1}` : digits
}

/** convertToAssets(sample) with both sides in their own decimals and symbols (share and asset decimals can differ). */
function VaultConversion({ chainId, vault }: { chainId: number; vault: OracleVault }) {
  const tokens = useOnchainTokens(chainId, [vault.asset])
  const asset = vault.asset ? tokens.get(vault.asset.toLowerCase()) : undefined
  if (vault.converted == null || vault.sample == null) return <>—</>
  const raw = `convertToAssets(${vault.sample}) = ${vault.converted}`
  if (vault.decimals == null || !asset) return <span className="font-mono text-[11px]" title={raw}>{vault.sample.toString()} → {vault.converted.toString()}</span>
  return (
    <span title={raw}>
      {formatPrice(Number(formatUnits(vault.sample, vault.decimals)))} {vault.symbol} → {formatPrice(Number(formatUnits(vault.converted, asset.decimals)))} {asset.symbol}
    </span>
  )
}
