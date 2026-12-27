import { useQuery } from '@tanstack/react-query'
import { fetchUnderlyingIcon, type MerklToken } from '@/lib/merkl/api'
import { TokenIcon } from '@/components/data/icons'
import { Sparkles } from 'lucide-react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { fmt } from '@/lib/format'
import type { RewardCampaign, Rewards } from '@/lib/merkl/hooks'
import { cn } from '@/lib/utils'

const sideLabel: Record<RewardCampaign['side'], string> = { supply: 'Supply', borrow: 'Borrow', collateral: 'Collateral', vault: 'Deposit' }

export function RewardIcon({ token, className }: { token: MerklToken; className?: string }) {
  const id = token.underlyingTokenId
  const underlying = useQuery({
    queryKey: ['merkl', 'token-icon', id],
    queryFn: ({ signal }) => fetchUnderlyingIcon(id!, signal),
    enabled: !!id && !token.icon,
    staleTime: 86_400_000,
    retry: false,
  })
  return <TokenIcon token={{ ...token, logo_uri: token.icon ?? underlying.data }} className={className} />
}

function TokenIcons({ campaigns }: { campaigns: RewardCampaign[] }) {
  const tokens = [...new Map(campaigns.flatMap((c) => c.tokens).map((t) => [`${t.chainId}:${t.address.toLowerCase()}`, t])).values()].slice(0, 3)
  return (
    <span className="flex -space-x-1">
      {tokens.map((t) => <RewardIcon key={`${t.chainId}:${t.address}`} token={t} className="size-3.5 ring-1 ring-background" />)}
    </span>
  )
}

/**
 * Merkl incentive APR next to a base rate. The headline counts only campaigns open to everyone; restricted
 * ones (whitelists) are listed in the card but never inflate the number a typical user sees.
 */
export function RewardBadge({ rewards, className }: { rewards: Rewards | undefined; className?: string }) {
  if (!rewards?.campaigns.length) return null
  const open = rewards.openApr
  return (
    <HoverCard openDelay={100} closeDelay={50}>
      <HoverCardTrigger asChild>
        <span tabIndex={0} className={cn('inline-flex cursor-help items-center gap-1 rounded-sm px-1 text-[11px] text-primary outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring', className)}>
          <Sparkles className="size-3" />
          <span className="num">{open > 0 ? `+${fmt.pct(open)}` : 'Rewards'}</span>
          <TokenIcons campaigns={rewards.campaigns} />
        </span>
      </HoverCardTrigger>
      <HoverCardContent align="end" className="w-80 space-y-2 p-3 text-xs" onClick={(e) => e.stopPropagation()}>
        <p className="font-medium">Merkl rewards</p>
        <RewardList campaigns={rewards.campaigns} />
        <p className="text-[11px] text-muted-foreground">APRs are Merkl estimates and change with TVL and token prices. Earned rewards are claimed from the Dashboard.</p>
      </HoverCardContent>
    </HoverCard>
  )
}

/** Every live campaign with its token, side, APR, end date and eligibility. */
export function RewardList({ campaigns }: { campaigns: RewardCampaign[] }) {
  return (
    <ul className="space-y-2">
      {campaigns.map((c) => (
        <li key={c.id} className="space-y-0.5 border-b border-dashed pb-2 last:border-0 last:pb-0">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <TokenIcons campaigns={[c]} />
              <span>{c.tokens.map((t) => t.symbol).join(', ') || 'Reward'}</span>
              <span className="text-muted-foreground">· {sideLabel[c.side]}</span>
            </span>
            <span className="num font-medium">{fmt.pct(c.apr)} APR</span>
          </div>
          <p className="text-[11px] text-muted-foreground">{c.name}</p>
          <p className="text-[11px] text-muted-foreground">
            {c.endsAt ? `Ends ${new Date(c.endsAt * 1000).toLocaleDateString()}` : 'No end date'}
            {c.restricted && <span className="text-warning"> · Eligible users only (not in the headline APR)</span>}
          </p>
        </li>
      ))}
    </ul>
  )
}
