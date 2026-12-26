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

/** Rows whose data is missing after loading settled (RPC down, a failed call or price): say where, offer a retry. */
export function ChainReadNotice({ incomplete, noun, onRetry }: { incomplete: { chainId: number; rows: number }[]; noun: string; onRetry: (chainIds: number[]) => void }) {
  if (!incomplete.length) return null
  const total = incomplete.reduce((sum, c) => sum + c.rows, 0)
  return (
    <Alert>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        Data is missing for {total} {noun}{total === 1 ? '' : 's'} on {incomplete.length === 1 ? chainName(incomplete[0]!.chainId) : incomplete.map((c) => `${chainName(c.chainId)} (${c.rows})`).join(', ')}{' '}
        (an on-chain read or a price failed). They may lack size, symbols or rates, so filters can leave them out.
        <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => onRetry(incomplete.map((c) => c.chainId))}>Retry now</Button>
      </AlertDescription>
    </Alert>
  )
}
