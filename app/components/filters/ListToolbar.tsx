import { Search } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { chainName } from '@/components/data/display'

/**
 * Controlled by local state so fast typing never loses keystrokes to a router update; the URL follows
 * after a short pause. External changes (reset, back/forward) still flow back into the box.
 */
export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  const [draft, setDraft] = useState(value)
  const sent = useRef(value)
  const emit = useRef(onChange)
  useLayoutEffect(() => {
    emit.current = onChange
  })
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value
      setDraft(value)
    }
  }, [value])
  useEffect(() => {
    if (draft === sent.current) return
    const timer = setTimeout(() => {
      sent.current = draft
      emit.current(draft)
    }, 200)
    return () => clearTimeout(timer)
  }, [draft])
  return (
    <div className="relative w-full sm:w-64">
      <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} className="h-8 pl-7 text-xs md:text-xs" />
    </div>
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

/** On-chain reads for some chains failed: their rows lack sizes/rates, so say which and offer a retry. */
export function ChainReadNotice({ chains, onRetry }: { chains: number[]; onRetry: () => void }) {
  if (!chains.length) return null
  return (
    <Alert>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        Could not read on-chain data on {chains.map(chainName).join(', ')}. Those rows show no size or rate and are not hidden as small.
        <Button size="sm" variant="outline" className="h-6 text-xs" onClick={onRetry}>Retry</Button>
      </AlertDescription>
    </Alert>
  )
}
