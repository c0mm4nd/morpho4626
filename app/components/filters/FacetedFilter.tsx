import { Check, PlusCircle, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'

export type FacetOption = { value: string; label: string; count: number; icon?: ReactNode }

/** shadcn data-table faceted filter: multi-select with per-option counts, searchable. */
export function FacetedFilter({ title, options, selected, onChange }: {
  title: string
  options: FacetOption[]
  selected: string[]
  onChange: (values: string[]) => void
}) {
  const set = new Set(selected)
  const toggle = (value: string) => {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    onChange([...next])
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
                  : options.filter((o) => set.has(o.value)).map((o) => <Badge key={o.value} variant="secondary" className="rounded-sm px-1 font-normal">{o.label}</Badge>)}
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
                const active = set.has(option.value)
                return (
                  <CommandItem key={option.value} value={`${option.label} ${option.value}`} onSelect={() => toggle(option.value)} className="text-xs">
                    <span className={cn('flex size-4 items-center justify-center rounded-sm border', active ? 'border-primary bg-primary text-primary-foreground' : 'opacity-50')}>
                      {active && <Check className="size-3" />}
                    </span>
                    {option.icon}
                    <span className="truncate">{option.label}</span>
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
 * Facet options: the option set comes from `all` rows (so a selected value never disappears), counts come
 * from `counted` (rows passing every other active filter). Zero-count options are dropped unless selected.
 */
export function facetOptions<T>(
  all: T[],
  counted: T[],
  key: (row: T) => string | undefined,
  label: (row: T) => string,
  icon?: (row: T) => ReactNode,
  selected: string[] = [],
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
  return [...map.values()]
    .filter((o) => o.count > 0 || chosen.has(o.value.toLowerCase()))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

export function ResetFilters({ active, onReset }: { active: boolean; onReset: () => void }) {
  if (!active) return null
  return <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={onReset}>Reset <X /></Button>
}
