import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

export type MineState = 'off' | 'disconnected' | 'loading' | 'error' | 'ready'

/** State of a "my positions" filter, so a missing wallet or a failed lookup never reads as "no results". */
export function mineState(on: boolean, address: string | undefined, query: { isPending: boolean; isError: boolean }): MineState {
  if (!on) return 'off'
  if (!address) return 'disconnected'
  if (query.isError) return 'error'
  return query.isPending ? 'loading' : 'ready'
}

/** The toggle; shown with a wallet, or while the URL asks for the filter so it can be switched off. */
export function MineToggle({ label, state, connected, count, pending, partial = false, onChange }: {
  label: string
  state: MineState
  connected: boolean
  /** Positions among the rows in view (not every position the account has). */
  count: number
  pending?: boolean
  /** Part of the position lookup failed: the count is a lower bound and is shown as such. */
  partial?: boolean
  onChange: (on: boolean) => void
}) {
  if (!connected && state === 'off') return null
  const suffix = !connected ? '' : pending ? ' (…)' : partial && !count ? ' (unknown)' : partial ? ` (${count}+, incomplete)` : count ? ` (${count})` : ''
  return (
    <label className={cn('flex h-8 items-center gap-2 rounded-md border px-2.5 text-xs', partial && 'border-destructive/60')}
      title={partial ? 'Some of your positions could not be loaded; the count is a lower bound' : undefined}>
      <Switch checked={state !== 'off'} onCheckedChange={onChange} className="scale-90" /> {label}{suffix}
    </label>
  )
}

export function MineNotice({ state, noun, onRetry, onClear }: { state: MineState; noun: string; onRetry: () => void; onClear: () => void }) {
  if (state === 'disconnected') {
    return (
      <Alert>
        <AlertDescription className="flex flex-wrap items-center gap-2">
          Connect a wallet to filter by your {noun}. Showing everything meanwhile.
          <Button size="sm" variant="outline" className="h-6 text-xs" onClick={onClear}>Turn off</Button>
        </AlertDescription>
      </Alert>
    )
  }
  if (state === 'error') {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center gap-2">
          Could not load your {noun}.
          <Button size="sm" variant="outline" className="h-6 text-xs" onClick={onRetry}>Retry</Button>
          <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={onClear}>Turn off filter</Button>
        </AlertDescription>
      </Alert>
    )
  }
  return null
}
