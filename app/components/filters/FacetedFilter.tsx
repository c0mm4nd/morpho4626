import { Check, PlusCircle, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { chainKey } from '@/lib/morpho-api/onchain'
import { cn } from '@/lib/utils'

/** `stale`: selected (e.g. from the URL or another network) but absent from the current rows. */
export type FacetOption = { value: string; label: string; count: number; icon?: ReactNode; stale?: boolean }

const suffix = (value: string) => value.slice(value.indexOf(':') + 1)

/** Which selected entry (lowercased) selects `value`: itself, or its plain address for a `chain:address` value. */
function selectedBy(selected: Set<string>, value: string) {
  const v = value.toLowerCase()
  if (selected.has(v)) return v
  return v.includes(':') && selected.has(suffix(v)) ? suffix(v) : undefined
}

const shortValue = (value: string) => {
  const plain = suffix(value)
  return plain.length > 14 ? `${plain.slice(0, 6)}…${plain.slice(-4)}` : plain
}

/** shadcn data-table faceted filter: multi-select with per-option counts, searchable. */
export function FacetedFilter({ title, options, selected, onChange }: {
  title: string
  options: FacetOption[]
  selected: string[]
  onChange: (values: string[]) => void
}) {
  // Case-insensitive throughout: a lowercase address in the URL selects the checksummed option. A plain
  // address (older link) selects every `chain:address` option carrying it.
  const set = new Set(selected.map((v) => v.toLowerCase()))
  const isActive = (value: string) => selectedBy(set, value) != null
  const toggle = (value: string) => {
    const via = selectedBy(set, value)
    if (via == null) return onChange([...selected, value])
    if (via === value.toLowerCase()) return onChange(selected.filter((v) => v.toLowerCase() !== via))
    // Deselecting one chain of a plain-address selection: keep the others, now chain-qualified.
    const siblings = options.filter((o) => o.value.toLowerCase() !== value.toLowerCase() && selectedBy(new Set([via]), o.value) != null).map((o) => o.value)
    onChange([...selected.filter((v) => v.toLowerCase() !== via), ...siblings])
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-8 border-dashed text-xs">
          <PlusCircle />
          {title}
          {set.size > 0 && (
            <>
              <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
              <Badge variant="secondary" className="rounded-sm px-1 font-normal lg:hidden">{set.size}</Badge>
              <span className="hidden gap-1 lg:flex">
                {set.size > 2
                  ? <Badge variant="secondary" className="rounded-sm px-1 font-normal">{set.size} selected</Badge>
                  : options.filter((o) => isActive(o.value)).map((o) => <Badge key={o.value} variant="secondary" className="rounded-sm px-1 font-normal">{o.label}</Badge>)}
              </span>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-60 p-0" align="start">
        <Command>
          <CommandInput placeholder={title} className="h-8 text-xs" />
          <CommandList className="max-h-72">
            <CommandEmpty>No results.</CommandEmpty>
            <CommandGroup>
              {options.map((option) => {
                const active = isActive(option.value)
                return (
                  <CommandItem key={option.value} value={`${option.label} ${option.value}`} onSelect={() => toggle(option.value)} className="text-xs">
                    <span className={cn('flex size-4 items-center justify-center rounded-sm border', active ? 'border-primary bg-primary text-primary-foreground' : 'opacity-50')}>
                      {active && <Check className="size-3" />}
                    </span>
                    {option.icon}
                    <span className={cn('truncate', option.stale && 'text-muted-foreground line-through')} title={option.stale ? 'Not available in this view' : undefined}>{option.label}</span>
                    <span className="num ml-auto text-[11px] text-muted-foreground">{option.count}</span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
            {set.size > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem onSelect={() => onChange([])} className="justify-center text-xs">Clear filter</CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Facet options: the option set comes from `all` rows, counts come from `counted` (rows passing every other
 * active filter). Zero-count options are dropped unless selected; a selected value no row carries (another
 * network, a hand-edited URL) is kept as a struck-through option so the filter stays visible and removable.
 */
export function facetOptions<T>(
  all: T[],
  counted: T[],
  key: (row: T) => string | undefined,
  label: (row: T) => string,
  icon?: (row: T) => ReactNode,
  selected: string[] = [],
  staleLabel: (value: string) => string = shortValue,
): FacetOption[] {
  const map = new Map<string, FacetOption>()
  for (const row of all) {
    const value = key(row)
    if (value && !map.has(value.toLowerCase())) map.set(value.toLowerCase(), { value, label: label(row), count: 0, icon: icon?.(row) })
  }
  for (const row of counted) {
    const value = key(row)
    const option = value ? map.get(value.toLowerCase()) : undefined
    if (option) option.count++
  }
  const chosen = new Set(selected.map((v) => v.toLowerCase()))
  const suffixes = new Set([...map.keys()].filter((k) => k.includes(':')).map(suffix))
  const stale = selected
    .filter((v, i) => !map.has(v.toLowerCase()) && !suffixes.has(v.toLowerCase()) && selected.findIndex((w) => w.toLowerCase() === v.toLowerCase()) === i)
    .map((value) => ({ value, label: staleLabel(value), count: 0, stale: true }))
  return [
    ...[...map.values()]
      .filter((o) => o.count > 0 || selectedBy(chosen, o.value) != null)
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    ...stale,
  ]
}

export function ResetFilters({ active, onReset }: { active: boolean; onReset: () => void }) {
  if (!active) return null
  return <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={onReset}>Reset <X /></Button>
}

/**
 * Token facet values are `chainId:address`: the same address on two chains is two different tokens. Plain
 * addresses (older links) are qualified with the chain when the scope is a single chain, else match on any.
 */
export function qualifyTokens(list: string[], chainIds: number[]) {
  return list.map((v) => (v.includes(':') || chainIds.length !== 1 ? v : chainKey(chainIds[0]!, v)))
}

export function inTokenList(list: string[], chainId: number, address: string) {
  const qualified = chainKey(chainId, address)
  return list.length === 0 || list.some((v) => (v.includes(':') ? v.toLowerCase() === qualified : v.toLowerCase() === address.toLowerCase()))
}
