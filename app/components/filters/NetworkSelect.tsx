import { Globe } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { chainName } from '@/components/data/display'
import { chains } from '@/lib/wagmi'

export const ALL_CHAINS = 'all'

/**
 * Resolves the list scope: every supported chain for "all", else the chosen chain. Without a `network` param
 * the list follows the top-bar network; an explicit choice is always written to the URL, even when it equals
 * the top-bar network, so it survives a top-bar switch or a shared link.
 */
export function resolveNetwork(value: string, fallback: number) {
  if (value === ALL_CHAINS) return chains.map((c) => c.id as number)
  const id = Number(value)
  return [chains.some((c) => c.id === id) ? id : fallback]
}

export function NetworkSelect({ value, fallback, onChange }: { value: string; fallback: number; onChange: (value: string) => void }) {
  const current = value === ALL_CHAINS ? ALL_CHAINS : String(resolveNetwork(value, fallback)[0])
  return (
    <Select value={current} onValueChange={onChange}>
      <SelectTrigger size="sm" className="h-8 w-44 text-xs" aria-label="List network">
        <Globe className="size-3.5 text-muted-foreground" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_CHAINS} className="text-xs">All chains</SelectItem>
        <SelectSeparator />
        {chains.map((c) => <SelectItem key={c.id} value={String(c.id)} className="text-xs">{c.name}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export function ChainBadge({ chainId }: { chainId: number }) {
  return <Badge variant="secondary" className="h-5 max-w-32 truncate px-1.5 text-[10px] font-normal">{chainName(chainId)}</Badge>
}
