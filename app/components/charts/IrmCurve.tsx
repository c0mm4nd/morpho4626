import { AdaptiveCurveIrmLib, MarketUtils, MathLib, type Market } from '@morpho-org/blue-sdk'
import { useMemo, useState } from 'react'
import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from 'recharts'
import { formatUnits } from 'viem'
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { fmt } from '@/lib/format'
import { axisTicks, DataTableView, percentAxis, seriesColors, tickStyle } from './TimeSeriesChart'

const config: ChartConfig = {
  supplyApy: { label: 'Supply APY', theme: seriesColors[1] },
  borrowApy: { label: 'Borrow APY', theme: seriesColors[2] },
}

/** Adaptive Curve IRM: instantaneous borrow / supply APY as a function of utilization at the current rate at target. */
export function IrmCurve({ market, height = 220 }: { market: Market; height?: number }) {
  const points = useMemo(() => {
    if (market.rateAtTarget == null) return []
    return Array.from({ length: 101 }, (_, i) => {
      const utilization = (BigInt(i) * MathLib.WAD) / 100n
      const { endBorrowRate } = AdaptiveCurveIrmLib.getBorrowRate(utilization, market.rateAtTarget!, 0n)
      const supplyRate = MathLib.wMulDown(MathLib.wMulDown(endBorrowRate, utilization), MathLib.WAD - market.fee)
      return { u: i, borrowApy: MarketUtils.rateToApy(endBorrowRate), supplyApy: MarketUtils.rateToApy(supplyRate) }
    })
  }, [market.rateAtTarget, market.fee])

  const [table, setTable] = useState(false)
  if (points.length === 0) return <p className="p-3 text-xs text-muted-foreground">This market does not use the Adaptive Curve IRM.</p>
  const current = Number(formatUnits(market.utilization, 16))
  const yTicks = axisTicks(0, Math.max(...points.map((p) => p.borrowApy)))
  const yAxis = percentAxis(yTicks)
  return (
    <div>
      <div className="flex justify-end px-1 pb-1">
        <button type="button" onClick={() => setTable((v) => !v)} className="text-[11px] text-muted-foreground hover:text-foreground">{table ? 'Chart' : 'Table'}</button>
      </div>
      {table ? (
        <>
        <p className="px-1 pb-1 text-[11px] text-muted-foreground">Sampled every 5% of utilization (the chart uses 1% steps).</p>
        <DataTableView
          data={points.filter((p) => p.u % 5 === 0).map((p) => ({ t: p.u, supplyApy: p.supplyApy, borrowApy: p.borrowApy }))}
          series={[{ key: 'supplyApy', label: 'Supply APY', slot: 1 }, { key: 'borrowApy', label: 'Borrow APY', slot: 2 }]}
          format={(v) => fmt.pct(v)} height={height} xLabel="Utilization" x={(u) => `${u}%`}
        />
        </>
      ) : (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
      <LineChart data={points} margin={{ top: 12, right: 12, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} strokeDasharray="2 4" />
        <XAxis dataKey="u" type="number" domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} tick={tickStyle} tickLine={false} axisLine={false} tickMargin={6} />
        <YAxis tickFormatter={yAxis} tick={tickStyle} tickLine={false} axisLine={false} width="auto" ticks={yTicks} domain={[yTicks[0]!, yTicks[yTicks.length - 1]!]} interval={0} />
        {/* Labels sit at opposite ends (target at the bottom, current at the top) so they never collide. */}
        <ReferenceLine x={90} stroke="var(--muted-foreground)" strokeOpacity={0.6} strokeDasharray="3 3" label={{ value: 'Target 90%', position: 'insideBottomRight', fontSize: 10, fill: 'var(--muted-foreground)' }} />
        <ReferenceLine x={current} stroke="var(--foreground)" strokeOpacity={0.7} label={{ value: `Now ${current.toFixed(1)}%`, position: current > 50 ? 'insideTopRight' : 'insideTopLeft', fontSize: 10, fill: 'var(--foreground)' }} />
        <ChartTooltip
          cursor
          content={<ChartTooltipContent indicator="line" labelFormatter={(_, p) => `Utilization ${p?.[0]?.payload?.u}%`}
            formatter={(value, name) => (
              <div className="flex w-full items-center justify-between gap-4">
                <span className="text-muted-foreground">{config[String(name)]?.label}</span>
                <span className="num font-medium text-foreground">{fmt.pct(Number(value))}</span>
              </div>
            )} />}
        />
        <Line dataKey="supplyApy" stroke="var(--color-supplyApy)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
        <Line dataKey="borrowApy" stroke="var(--color-borrowApy)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
        <ChartLegend itemSorter={(item) => (item.dataKey === 'supplyApy' ? 0 : 1)} content={<ChartLegendContent />} />
      </LineChart>
    </ChartContainer>
      )}
    </div>
  )
}
