import { useMemo, useState } from 'react'
import { Area, AreaChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import {
  ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig,
} from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { HistoryLookback } from '@/lib/morpho-api/rest'
import { cn } from '@/lib/utils'

/**
 * Categorical slots 1–2 of the dataviz reference palette, stepped per mode; validated as an adjacent
 * pair on our card surfaces (light #ffffff, dark #17181c): CVD ΔE ≥ 24, normal ΔE ≥ 31, ≥ 3:1 contrast.
 */
export const seriesColors = {
  1: { light: '#2a78d6', dark: '#3987e5' },
  2: { light: '#eb6834', dark: '#d95926' },
} as const

export const ranges: { value: HistoryLookback; label: string }[] = [
  { value: 'seven_days', label: '7D' },
  { value: 'thirty_days', label: '30D' },
  { value: 'ninety_days', label: '90D' },
  { value: 'one_year', label: '1Y' },
  { value: 'inception', label: 'All' },
]

export function RangeToggle({ value, onChange }: { value: HistoryLookback; onChange: (value: HistoryLookback) => void }) {
  return (
    <ToggleGroup type="single" variant="outline" size="sm" value={value} onValueChange={(v) => v && onChange(v as HistoryLookback)}>
      {ranges.map((range) => (
        <ToggleGroupItem key={range.value} value={range.value} className="h-7 px-2 text-[11px]">{range.label}</ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export type Series = { key: string; label: string; slot: keyof typeof seriesColors }
export type Point = { t: number } & Record<string, number | null | undefined>

const dateFormat = (lookback: HistoryLookback) => (t: number) =>
  new Date(t * 1000).toLocaleString(undefined, lookback === 'seven_days'
    ? { month: 'short', day: 'numeric', hour: '2-digit' }
    : lookback === 'one_year' || lookback === 'inception' ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' })

/** Line (rates) or area (single magnitude) over time with a crosshair tooltip and a data-table view. */
export function TimeSeriesChart({
  title, data, series, format, axisFormat = format, lookback, kind = 'line', loading, className, height = 200,
}: {
  title: string
  data: Point[] | undefined
  series: Series[]
  format: (value: number) => string
  /** Coarser tick labels for the y-axis; defaults to `format`. */
  axisFormat?: (value: number) => string
  lookback: HistoryLookback
  kind?: 'line' | 'area'
  loading?: boolean
  className?: string
  height?: number
}) {
  const [table, setTable] = useState(false)
  const config = useMemo<ChartConfig>(
    () => Object.fromEntries(series.map((s) => [s.key, { label: s.label, theme: seriesColors[s.slot] }])),
    [series],
  )
  const tick = dateFormat(lookback)
  const empty = !loading && (!data || data.length === 0)

  return (
    <div className={cn('rounded-md border bg-card', className)}>
      <div className="flex items-center justify-between border-b px-3 py-2">
        <h4 className="text-xs font-semibold">{title}</h4>
        <button type="button" onClick={() => setTable((v) => !v)} className="text-[11px] text-muted-foreground hover:text-foreground">
          {table ? 'Chart' : 'Table'}
        </button>
      </div>
      <div className={cn('p-2 transition-opacity', loading && data && 'opacity-50')}>
        {loading && !data ? <Skeleton style={{ height }} className="w-full" />
          : empty ? <div style={{ height }} className="grid place-items-center text-xs text-muted-foreground">No history for this range.</div>
          : table ? <DataTableView data={data!} series={series} format={format} tick={tick} height={height} />
          : (
            <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
              {kind === 'area' ? (
                <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <defs>
                    {series.map((s) => (
                      <linearGradient key={s.key} id={`fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={`var(--color-${s.key})`} stopOpacity={0.25} />
                        <stop offset="100%" stopColor={`var(--color-${s.key})`} stopOpacity={0.02} />
                      </linearGradient>
                    ))}
                  </defs>
                  <Axes tick={tick} format={axisFormat} />
                  <ChartTooltip cursor content={<ChartTooltipContent indicator="line" labelFormatter={(_, p) => tick(Number(p?.[0]?.payload?.t))} formatter={tooltipFormatter(config, format)} />} />
                  {series.map((s) => (
                    <Area key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} strokeWidth={2} fill={`url(#fill-${s.key})`} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                  ))}
                  {series.length > 1 && <ChartLegend itemSorter={(item) => series.findIndex((s) => s.key === item.dataKey)} content={<ChartLegendContent />} />}
                </AreaChart>
              ) : (
                <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <Axes tick={tick} format={axisFormat} />
                  <ChartTooltip cursor content={<ChartTooltipContent indicator="line" labelFormatter={(_, p) => tick(Number(p?.[0]?.payload?.t))} formatter={tooltipFormatter(config, format)} />} />
                  {series.map((s) => (
                    <Line key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                  ))}
                  {series.length > 1 && <ChartLegend itemSorter={(item) => series.findIndex((s) => s.key === item.dataKey)} content={<ChartLegendContent />} />}
                </LineChart>
              )}
            </ChartContainer>
          )}
      </div>
    </div>
  )
}

function Axes({ tick, format }: { tick: (t: number) => string; format: (v: number) => string }) {
  return (
    <>
      <CartesianGrid vertical={false} strokeDasharray="2 4" />
      <XAxis dataKey="t" type="number" domain={['dataMin', 'dataMax']} scale="time" tickFormatter={tick} tickLine={false} axisLine={false} minTickGap={48} tickMargin={6} />
      <YAxis tickFormatter={format} tickLine={false} axisLine={false} width={64} tickMargin={4} />
    </>
  )
}

/** Values lead (strong), series names follow (muted), keyed by a short stroke. */
function tooltipFormatter(config: ChartConfig, format: (v: number) => string) {
  return (value: unknown, name: unknown) => (
    <div className="flex w-full items-center justify-between gap-4">
      <span className="text-muted-foreground">{config[String(name)]?.label ?? String(name)}</span>
      <span className="num font-medium text-foreground">{format(Number(value))}</span>
    </div>
  )
}

function DataTableView({ data, series, format, tick, height }: { data: Point[]; series: Series[]; format: (v: number) => string; tick: (t: number) => string; height: number }) {
  return (
    <div style={{ height }} className="overflow-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-card text-[11px] text-muted-foreground">
          <tr><th className="px-2 py-1 text-left font-medium">Date</th>{series.map((s) => <th key={s.key} className="px-2 py-1 text-right font-medium">{s.label}</th>)}</tr>
        </thead>
        <tbody className="num">
          {[...data].reverse().map((point) => (
            <tr key={point.t} className="border-t">
              <td className="px-2 py-1 text-muted-foreground">{tick(point.t)}</td>
              {series.map((s) => <td key={s.key} className="px-2 py-1 text-right">{point[s.key] == null ? '—' : format(point[s.key] as number)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
