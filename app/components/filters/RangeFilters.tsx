import { SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'

export type RangeField = {
  key: string
  label: string
  /** usd: dollars; pct: entered and shown as percent, stored as a 0–1 ratio. */
  unit: 'usd' | 'pct'
  bound: 'min' | 'max'
}

const display = (field: RangeField, value: number) => (field.unit === 'usd'
  ? `$${Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value)}`
  : `${+(value * 100).toFixed(4)}%`)

export const describeRange = (field: RangeField, value: number) => `${field.label} ${field.bound === 'min' ? '≥' : '≤'} ${display(field, value)}`

/** "More filters": numeric min/max thresholds, applied together. */
export function RangeFilters({ fields, values, onChange }: {
  fields: RangeField[]
  values: Record<string, number | undefined>
  onChange: (values: Record<string, number | undefined>) => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!open) return
    setDraft(Object.fromEntries(fields.map((f) => {
      const v = values[f.key]
      return [f.key, v == null ? '' : String(f.unit === 'pct' ? +(v * 100).toFixed(6) : v)]
    })))
  }, [open, fields, values])
  const active = fields.filter((f) => values[f.key] != null).length

  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    if (open) setErrors({})
  }, [open])

  const apply = () => {
    const next: Record<string, number | undefined> = {}
    const problems: Record<string, string> = {}
    for (const f of fields) {
      // Thousands separators and spaces are fine ("1,000,000"); anything else unparsable is an error, not "any".
      const raw = draft[f.key]?.replace(/[,_\s]/g, '')
      if (!raw) continue
      const n = Number(raw)
      if (!Number.isFinite(n)) problems[f.key] = 'Enter a number'
      else next[f.key] = f.unit === 'pct' ? n / 100 : n
    }
    // A min above its max can never match anything.
    for (const min of fields.filter((f) => f.bound === 'min')) {
      const max = fields.find((f) => f.bound === 'max' && f.label === min.label)
      const lo = next[min.key]
      const hi = max && next[max.key]
      if (max && lo != null && hi != null && lo > hi) problems[max.key] = 'Must be at least the minimum'
    }
    setErrors(problems)
    if (Object.keys(problems).length) return
    onChange(Object.fromEntries(fields.map((f) => [f.key, next[f.key]])))
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-8 text-xs">
          <SlidersHorizontal /> More filters
          {active > 0 && <Badge variant="secondary" className="rounded-sm px-1 font-normal">{active}</Badge>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 space-y-3 p-3" align="start">
        <form onSubmit={(e) => { e.preventDefault(); apply() }} className="space-y-2.5">
          {fields.map((f) => (
            <div key={f.key} className="grid grid-cols-[1fr_7rem] items-center gap-x-2 gap-y-1">
              <Label htmlFor={`range-${f.key}`} className="text-xs text-muted-foreground">{f.label} {f.bound === 'min' ? '≥' : '≤'}</Label>
              <div className={cn('flex items-center rounded-md border bg-background focus-within:ring-2 focus-within:ring-ring', errors[f.key] && 'border-destructive')}>
                {f.unit === 'usd' && <span className="pl-2 text-xs text-muted-foreground">$</span>}
                <Input
                  id={`range-${f.key}`} inputMode="decimal" placeholder="any" value={draft[f.key] ?? ''}
                  aria-invalid={!!errors[f.key]} aria-describedby={errors[f.key] ? `range-${f.key}-error` : undefined}
                  onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                  className="num h-7 border-0 bg-transparent px-2 text-xs shadow-none focus-visible:ring-0 md:text-xs dark:bg-transparent"
                />
                {f.unit === 'pct' && <span className="pr-2 text-xs text-muted-foreground">%</span>}
              </div>
              {errors[f.key] && <p id={`range-${f.key}-error`} className="col-span-2 text-right text-[11px] text-destructive">{errors[f.key]}</p>}
            </div>
          ))}
          <Separator />
          <div className="flex justify-between">
            <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setDraft({}); setErrors({}) }}>Clear</Button>
            <Button type="submit" size="sm" className="h-7 text-xs">Apply</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Drops min/max pairs that cannot both hold (a hand-edited `?minUtil=0.9&maxUtil=0.2`): they are reported
 * as `ignored` for the chips instead of silently emptying the list.
 */
export function sanitizeRanges<K extends string>(fields: RangeField[], values: Record<K, number | undefined>) {
  const out: Record<string, number | undefined> = { ...values }
  const ignored = new Set<string>()
  for (const min of fields.filter((f) => f.bound === 'min')) {
    const max = fields.find((f) => f.bound === 'max' && f.label === min.label)
    const lo = values[min.key as K]
    const hi = max ? values[max.key as K] : undefined
    if (max && lo != null && hi != null && lo > hi) {
      out[min.key] = undefined
      out[max.key] = undefined
      ignored.add(min.key).add(max.key)
    }
  }
  return { values: out as Record<K, number | undefined>, ignored }
}

/** One removable chip per active range threshold. */
export function RangeChips({ fields, values, ignored, onRemove }: {
  fields: RangeField[]
  values: Record<string, number | undefined>
  ignored?: Set<string>
  onRemove: (key: string) => void
}) {
  const active = fields.filter((f) => values[f.key] != null)
  if (!active.length) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {active.map((f) => (
        <Badge key={f.key} variant="secondary" className={cn('h-6 gap-1 pr-1 text-[11px] font-normal', ignored?.has(f.key) && 'text-destructive')}
          title={ignored?.has(f.key) ? 'Minimum is above maximum, so this pair is ignored' : undefined}>
          <span className={cn(ignored?.has(f.key) && 'line-through')}>{describeRange(f, values[f.key]!)}</span>
          <button type="button" aria-label={`Remove ${f.label} filter`} onClick={() => onRemove(f.key)} className="rounded-sm p-0.5 hover:bg-background"><X className="size-3" /></button>
        </Badge>
      ))}
    </div>
  )
}
