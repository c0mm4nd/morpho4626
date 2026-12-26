import { useMemo, useState } from 'react'
import { Area, AreaChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import {
  ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig,
} from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { HistoryLookback } from '@/lib/morpho-api/rest'
import { fmt } from '@/lib/format'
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

/** Tick labels sized to the data's actual span (a young market's "All" can cover only days). */
function tickFormat(points: Point[] | undefined) {
  const span = points && points.length > 1 ? points[points.length - 1]!.t - points[0]!.t : 0
  const options: Intl.DateTimeFormatOptions = span <= 2 * 86_400 ? { hour: '2-digit', minute: '2-digit' }
    : span <= 10 * 86_400 ? { month: 'short', day: 'numeric', hour: '2-digit' }
    : span <= 200 * 86_400 ? { month: 'short', day: 'numeric' }
    : { month: 'short', year: '2-digit' }
  return (t: number) => new Date(t * 1000).toLocaleString(undefined, options)
}

/** Tooltip and table always carry the full timestamp so hourly / weekly points stay distinguishable. */
const fullDate = (t: number) => new Date(t * 1000).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })

/** Percentage axis with just enough decimals that ticks never collapse onto the same label. */
export function percentAxis(max: number) {
  // One significant digit more than the magnitude of the largest value, as a percentage (5.5% → 1 decimal).
  const pct = max * 100
  const digits = pct > 0 ? Math.min(12, Math.max(1, Math.ceil(-Math.log10(pct)) + 1)) : 1
  return (v: number) => fmt.pct(v, digits)
}

export const maxOf = (points: Point[] | undefined, keys: string[]) =>
  Math.max(0, ...(points ?? []).flatMap((p) => keys.map((k) => p[k] ?? 0)).filter((v): v is number => Number.isFinite(v)))

type AxisDomain = [number | 'auto', number | 'auto']

export const tickStyle = { fill: 'var(--muted-foreground)', fontSize: 11 }

/** Line (rates) or area (single magnitude) over time with a crosshair tooltip and a data-table view. */
export function TimeSeriesChart({
  title, data, series, format, axisFormat = format, lookback, kind = 'line', loading, error, onRetry, className, height = 200,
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
  /** The request behind this chart failed: say so instead of "no history". */
  error?: boolean
  onRetry?: () => void
  className?: string
  height?: number
}) {
  const [table, setTable] = useState(false)
  const config = useMemo<ChartConfig>(
    () => Object.fromEntries(series.map((s) => [s.key, { label: s.label, theme: seriesColors[s.slot] }])),
    [series],
  )
  // Series without a single value (e.g. a failed APY request) are dropped instead of drawing empty axes.
  const visible = useMemo(() => series.filter((s) => data?.some((p) => p[s.key] != null)), [series, data])
  const tick = tickFormat(data)
  // Domain from both extremes: anchor at zero, follow negatives down, and give an all-zero series [0, 1]
  // instead of Recharts' default 0–4 ("400%").
  // Only pin an end where it must be pinned; 'auto' keeps Recharts' nice, rounded ticks.
  const domain = useMemo<AxisDomain>(() => {
    const values = (data ?? []).flatMap((p) => visible.map((s) => p[s.key])).filter((v): v is number => v != null && Number.isFinite(v))
    const min = values.length ? Math.min(...values) : 0
    const max = values.length ? Math.max(...values) : 0
    if (min === 0 && max === 0) return [0, 1]
    return [min < 0 ? 'auto' : 0, max > 0 ? 'auto' : 0]
  }, [data, visible])
  const empty = !loading && (!data || data.length === 0 || visible.length === 0)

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
          : empty && error ? (
            <div style={{ height }} className="flex flex-col items-center justify-center gap-2 text-xs">
              <span className="text-destructive">Could not load this history.</span>
              {onRetry && <button type="button" onClick={onRetry} className="rounded border px-2 py-0.5 text-muted-foreground hover:text-foreground">Retry</button>}
            </div>
          )
          : empty ? <div style={{ height }} className="grid place-items-center text-xs text-muted-foreground">No history for this range.</div>
          : table ? <DataTableView data={data!} series={visible} format={format} height={height} />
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
                  <Axes tick={tick} format={axisFormat} domain={domain} />
                  <ChartTooltip cursor content={<ChartTooltipContent indicator="line" labelFormatter={(_, p) => fullDate(Number(p?.[0]?.payload?.t))} formatter={tooltipFormatter(config, format, visible.length === 1)} />} />
                  {visible.map((s) => (
                    <Area key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} strokeWidth={2} fill={`url(#fill-${s.key})`} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                  ))}
                  {visible.length > 1 && <ChartLegend itemSorter={(item) => visible.findIndex((s) => s.key === item.dataKey)} content={<ChartLegendContent />} />}
                </AreaChart>
              ) : (
                <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <Axes tick={tick} format={axisFormat} domain={domain} />
                  <ChartTooltip cursor content={<ChartTooltipContent indicator="line" labelFormatter={(_, p) => fullDate(Number(p?.[0]?.payload?.t))} formatter={tooltipFormatter(config, format, visible.length === 1)} />} />
                  {visible.map((s) => (
                    <Line key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                  ))}
                  {visible.length > 1 && <ChartLegend itemSorter={(item) => visible.findIndex((s) => s.key === item.dataKey)} content={<ChartLegendContent />} />}
                </LineChart>
              )}
            </ChartContainer>
          )}
      </div>
    </div>
  )
}

function Axes({ tick, format, domain }: { tick: (t: number) => string; format: (v: number) => string; domain: AxisDomain }) {
  return (
    <>
      <CartesianGrid vertical={false} strokeDasharray="2 4" />
      <XAxis dataKey="t" type="number" domain={['dataMin', 'dataMax']} scale="time" tickFormatter={tick} tick={tickStyle} tickLine={false} axisLine={false} minTickGap={56} tickMargin={6} />
      {/* width="auto": Recharts measures the rendered tick labels, so no label is ever clipped. */}
      <YAxis tickFormatter={format} tick={tickStyle} tickLine={false} axisLine={false} width="auto" tickMargin={4} domain={domain} />
    </>
  )
}

/**
 * Values lead (strong), series names follow (muted), keyed by a short stroke. With a single series the
 * shadcn tooltip nests the label into the row, so the date is rendered here instead.
 */
function tooltipFormatter(config: ChartConfig, format: (v: number) => string, single: boolean) {
  return (value: unknown, name: unknown, item: { payload?: { t?: number } }) => (
    <div className="flex w-full flex-col gap-0.5">
      {single && item?.payload?.t != null && <span className="text-muted-foreground">{fullDate(item.payload.t)}</span>}
      <div className="flex w-full items-center justify-between gap-4">
        <span className="text-muted-foreground">{config[String(name)]?.label ?? String(name)}</span>
        <span className="num font-medium text-foreground">{format(Number(value))}</span>
      </div>
    </div>
  )
}

export function DataTableView({ data, series, format, height, xLabel = 'Date', x = fullDate }: {
  data: Point[]; series: Series[]; format: (v: number) => string; height: number; xLabel?: string; x?: (t: number) => string
}) {
  return (
    <div style={{ height }} className="overflow-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-card text-[11px] text-muted-foreground">
          <tr><th className="px-2 py-1 text-left font-medium">{xLabel}</th>{series.map((s) => <th key={s.key} className="px-2 py-1 text-right font-medium">{s.label}</th>)}</tr>
        </thead>
        <tbody className="num">
          {[...data].reverse().map((point) => (
            <tr key={point.t} className="border-t">
              <td className="px-2 py-1 text-muted-foreground">{x(point.t)}</td>
              {series.map((s) => <td key={s.key} className="px-2 py-1 text-right">{point[s.key] == null ? '—' : format(point[s.key] as number)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
