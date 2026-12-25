import { formatUnits, parseUnits } from 'viem'
import { TokenIcon } from '@/components/data/display'
import { Input } from '@/components/ui/input'
import { fmt } from '@/lib/format'
import type { TokenMeta } from '@/lib/morpho-api/onchain'
import { cn } from '@/lib/utils'

/** Parses a decimal string into base units; returns null for empty/invalid/over-precise input. */
export function parseAmount(value: string, decimals: number | undefined): bigint | null {
  const trimmed = value.trim()
  if (!trimmed || decimals == null || !/^\d*\.?\d*$/.test(trimmed) || trimmed === '.') return null
  const [, fraction = ''] = trimmed.split('.')
  if (fraction.length > decimals) return null
  try {
    return parseUnits(trimmed, decimals)
  } catch {
    return null
  }
}

export function AmountInput({
  label, value, onChange, token, balance, balanceLabel = 'Balance', max, price, disabled, error,
}: {
  label: string
  value: string
  onChange: (value: string, isMax: boolean) => void
  token?: TokenMeta
  balance?: bigint
  balanceLabel?: string
  /** Amount filled by the MAX button; defaults to `balance`. */
  max?: bigint
  price?: number
  disabled?: boolean
  error?: string | null
}) {
  const decimals = token?.decimals
  const amount = parseAmount(value, decimals)
  const maxValue = max ?? balance
  const usd = amount != null && decimals != null && price != null ? Number(formatUnits(amount, decimals)) * price : null
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="font-medium uppercase tracking-wide">{label}</span>
        {balance != null && (
          <span className="num">{balanceLabel}: {fmt.exact(balance, decimals, 4)} {token?.symbol}</span>
        )}
      </div>
      <div className={cn('flex items-center gap-2 rounded-md border bg-background px-2.5 focus-within:ring-2 focus-within:ring-ring', error && 'border-destructive')}>
        <TokenIcon token={token} />
        <Input
          inputMode="decimal"
          placeholder="0.00"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value.replace(',', '.'), false)}
          className="num h-10 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0 md:text-base dark:bg-transparent"
        />
        <span className="text-xs font-medium text-muted-foreground">{token?.symbol}</span>
        {maxValue != null && decimals != null && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(formatUnits(maxValue, decimals), true)}
            className="rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase text-primary hover:bg-accent disabled:opacity-50"
          >
            Max
          </button>
        )}
      </div>
      <div className="flex justify-between text-[11px]">
        <span className="text-destructive">{error}</span>
        <span className="num text-muted-foreground">{usd != null ? fmt.usdExact(usd) : ''}</span>
      </div>
    </div>
  )
}
