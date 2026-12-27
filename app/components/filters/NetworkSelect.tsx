import { ChainIcon } from '@/components/data/icons'
import { isReadOnlyChain } from '@/lib/chains'
import { Globe } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { chainName } from '@/components/data/display'
import { chains } from '@/lib/wagmi'

export const ALL_CHAINS = 'all'
const AUTO = 'auto'

/**
 * Resolves the list scope: every supported chain for "all", else the chosen chain. Without a `network` param
 * the list follows the top-bar network; an explicit choice is always written to the URL, even when it equals
 * the top-bar network, so it survives a top-bar switch or a shared link.
 */
export function resolveNetwork(value: string, fallback: number) {
  if (value === ALL_CHAINS) return chains.map((c) => c.id as number)
  const id = explicitChain(value)
  return [id ?? fallback]
}

/** A supported chain id written exactly (`8453`; not `08453`, `8453.0` or ` 8453`), else undefined. */
function explicitChain(value: string) {
  const id = Number(value)
  return String(id) === value && chains.some((c) => c.id === id) ? id : undefined
}

export function NetworkSelect({ value, fallback, onChange }: { value: string; fallback: number; onChange: (value: string) => void }) {
  // With no explicit choice the list follows the top bar ("auto"); picking that same chain by name pins it.
  const current = value === ALL_CHAINS ? ALL_CHAINS : explicitChain(value) != null ? value : AUTO
  return (
    <Select value={current} onValueChange={(v) => onChange(v === AUTO ? '' : v)}>
      <SelectTrigger size="sm" className="h-8 w-auto max-w-72 text-xs" aria-label="List network">
        <Globe className="size-3.5 text-muted-foreground" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_CHAINS} className="text-xs">All chains</SelectItem>
        <SelectItem value={AUTO} className="text-xs">Wallet · <NetworkLabel chainId={fallback} /></SelectItem>
        <SelectSeparator />
        {chains.map((c) => <SelectItem key={c.id} value={String(c.id)} className="text-xs"><NetworkLabel chainId={c.id} /></SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export function NetworkLabel({ chainId }: { chainId: number }) {
  return <span className="inline-flex items-center gap-1.5">
    <ChainIcon chainId={chainId} />
    {chainName(chainId)}
    {isReadOnlyChain(chainId) && <span className="text-[10px] text-muted-foreground">Read-only</span>}
  </span>
}

export function ChainBadge({ chainId }: { chainId: number }) {
  return <Badge variant="secondary" className="h-5 gap-1 px-1.5 text-[10px] font-normal"><NetworkLabel chainId={chainId} /></Badge>
}
