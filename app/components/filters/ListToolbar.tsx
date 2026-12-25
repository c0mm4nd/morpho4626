import { Search } from 'lucide-react'
import type { ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <div className="relative w-full sm:w-64">
      <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-8 pl-7 text-xs md:text-xs" />
    </div>
  )
}

export function AssetSelect({ value, onChange, options, label = 'All assets' }: {
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  label?: string
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className="h-8 w-40 text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{label}</SelectItem>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export const sizeThresholds = { all: 0, '100k': 100_000, '1m': 1_000_000 } as const
export type SizeThreshold = keyof typeof sizeThresholds

export function SizeToggle({ value, onChange }: { value: SizeThreshold; onChange: (value: SizeThreshold) => void }) {
  return (
    <ToggleGroup type="single" variant="outline" size="sm" value={value} onValueChange={(v) => v && onChange(v as SizeThreshold)}>
      <ToggleGroupItem value="all" className="h-8 px-2.5 text-xs">All</ToggleGroupItem>
      <ToggleGroupItem value="100k" className="h-8 px-2.5 text-xs">&gt;$100k</ToggleGroupItem>
      <ToggleGroupItem value="1m" className="h-8 px-2.5 text-xs">&gt;$1M</ToggleGroupItem>
    </ToggleGroup>
  )
}

export function ListToolbar({ children, status }: { children: ReactNode; status?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {children}
      <div className="ml-auto text-xs text-muted-foreground num">{status}</div>
    </div>
  )
}
