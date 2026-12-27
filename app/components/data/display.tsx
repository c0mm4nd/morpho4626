import { Check, Copy, ExternalLink } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { formatUnits } from 'viem'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { fmt, shortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import { chains } from '@/lib/wagmi'
import type { TokenMeta } from '@/lib/morpho-api/onchain'

export function explorerUrl(chainId: number, path: `address/${string}` | `tx/${string}`) {
  const base = chains.find((chain) => chain.id === chainId)?.blockExplorers?.default.url
  return base ? `${base}/${path}` : undefined
}

export function chainName(chainId: number) {
  return chains.find((chain) => chain.id === chainId)?.name ?? `Chain ${chainId}`
}

export function TokenIcon({ token, symbol, className }: { token?: Pick<TokenMeta, 'logo_uri' | 'symbol'>; symbol?: string; className?: string }) {
  const label = token?.symbol ?? symbol ?? '?'
  return (
    <Avatar className={cn('size-5 shrink-0 border border-background bg-muted', className)}>
      {token?.logo_uri && <AvatarImage src={token.logo_uri} alt="" />}
      <AvatarFallback className="text-[9px] font-semibold uppercase">{label.slice(0, 2)}</AvatarFallback>
    </Avatar>
  )
}

export function TokenLabel({ token, fallback, sub }: { token?: TokenMeta; fallback?: string; sub?: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <TokenIcon token={token} symbol={fallback} />
      <span className="min-w-0">
        <span className="block truncate font-medium text-foreground">{token?.symbol ?? fallback ?? '…'}</span>
        {sub && <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>}
      </span>
    </span>
  )
}

export function TokenPair({ collateral, loan, sub }: { collateral?: TokenMeta; loan?: TokenMeta; sub?: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span className="flex -space-x-1.5">
        <TokenIcon token={collateral} />
        <TokenIcon token={loan} />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium text-foreground">
          {collateral?.symbol ?? '…'}<span className="px-1 text-muted-foreground">/</span>{loan?.symbol ?? '…'}
        </span>
        {sub && <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>}
      </span>
    </span>
  )
}

export function AddressLink({ chainId, address, label, className }: { chainId: number; address: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  const url = explorerUrl(chainId, `address/${address}`)
  return (
    <span className={cn('inline-flex items-center gap-1 font-mono text-xs text-muted-foreground', className)}>
      <span title={address}>{label ?? shortAddress(address)}</span>
      <button
        type="button"
        aria-label="Copy address"
        className="rounded p-0.5 hover:bg-accent hover:text-foreground"
        onClick={(event) => {
          event.stopPropagation()
          void navigator.clipboard.writeText(address).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1200)
          })
        }}
      >
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      </button>
      {url && (
        <a href={url} target="_blank" rel="noreferrer" aria-label="Open in explorer" onClick={(e) => e.stopPropagation()} className="rounded p-0.5 hover:bg-accent hover:text-foreground">
          <ExternalLink className="size-3" />
        </a>
      )}
    </span>
  )
}

export type Tone = 'success' | 'warning' | 'destructive' | 'muted'

/** Thresholds compare the exact WAD value, so 1.4999… is never coloured safe. */
export function healthTone(healthFactor: bigint | null | undefined): Tone {
  if (healthFactor == null) return 'muted'
  return healthFactor >= 1_500_000_000_000_000_000n ? 'success' : healthFactor >= 1_100_000_000_000_000_000n ? 'warning' : 'destructive'
}

export const toneClass: Record<Tone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  destructive: 'text-destructive',
  muted: 'text-muted-foreground',
}

export function HealthFactor({ value, className, minimum }: { value: bigint | null | undefined; className?: string; minimum?: bigint }) {
  return (
    <span className={cn('num font-medium', toneClass[healthTone(value)], className)}>
      {fmt.hf(value, undefined, minimum)}
    </span>
  )
}

/** Utilization bar; takes a WAD bigint (Morpho) or a 0–1 ratio. */
export function Utilization({ value }: { value: bigint | number | undefined }) {
  const pct = value == null ? 0 : Math.min(100, typeof value === 'number' ? value * 100 : Number(formatUnits(value, 16)))
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span className="num w-12 text-right">{value == null ? '—' : `${pct.toFixed(1)}%`}</span>
      <span className="h-1 w-12 overflow-hidden rounded-full bg-muted">
        <span className={cn('block h-full rounded-full', pct > 95 ? 'bg-destructive' : pct > 85 ? 'bg-warning' : 'bg-primary')} style={{ width: `${pct}%` }} />
      </span>
    </span>
  )
}

export function Apy({ value, className }: { value: number | null | undefined; className?: string }) {
  return <span className={cn('num', className)}>{fmt.pct(value)}</span>
}

export function Stat({ label, value, sub, hint, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; hint?: string; className?: string }) {
  const title = <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
  return (
    <div className={cn('min-w-0 px-4 py-3', className)}>
      {hint ? (
        <Tooltip>
          <TooltipTrigger asChild><span className="cursor-help underline decoration-dotted underline-offset-2">{title}</span></TooltipTrigger>
          <TooltipContent>{hint}</TooltipContent>
        </Tooltip>
      ) : title}
      <div className="num mt-1 truncate text-base font-semibold">{value}</div>
      {sub && <div className="num truncate text-xs text-muted-foreground">{sub}</div>}
    </div>
  )
}

export function StatGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 divide-x divide-y rounded-md border bg-card sm:grid-cols-3 lg:grid-cols-6 lg:divide-y-0 [&>*]:border-border', className)}>
      {children}
    </div>
  )
}

export function PageHeader({ title, description, actions, meta }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; meta?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">{title}</h2>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
        {meta && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">{meta}</div>}
      </div>
      {actions && <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">{actions}</div>}
    </div>
  )
}

export function VersionBadge({ version }: { version: 'v1' | 'v2' }) {
  return <Badge variant="outline" className="h-4 px-1 font-mono text-[10px] text-muted-foreground">{version.toUpperCase()}</Badge>
}

export function Section({ title, actions, children, className }: { title: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('space-y-2', className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  )
}
