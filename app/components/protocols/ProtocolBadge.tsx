import { Badge } from '@/components/ui/badge'
import type { TokenMeta } from '@/lib/morpho-api/onchain'
import { protocols, type ProtocolId, type TokenRef } from '@/lib/protocols/types'
import { cn } from '@/lib/utils'

export function ProtocolBadge({ protocol, className }: { protocol: ProtocolId; className?: string }) {
  const meta = protocols[protocol]
  return (
    <Badge variant="outline" className={cn('h-5 gap-1 px-1.5 text-[10px] font-normal', className)}>
      <span className="size-1.5 rounded-full" style={{ backgroundColor: meta.color }} aria-hidden />
      {meta.name}
    </Badge>
  )
}

/** TokenRef → the TokenMeta shape the shared token components take. */
export const asMeta = (token: TokenRef | undefined): TokenMeta | undefined =>
  token ? { address: token.address as TokenMeta['address'], symbol: token.symbol, decimals: token.decimals, logo_uri: token.logo } : undefined
