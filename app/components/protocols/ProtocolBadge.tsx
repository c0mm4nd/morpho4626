import { ProtocolIcon } from '@/components/data/icons'
import { Badge } from '@/components/ui/badge'
import type { TokenMeta } from '@/lib/morpho-api/onchain'
import { protocols, type ProtocolId, type TokenRef } from '@/lib/protocols/types'
import { cn } from '@/lib/utils'

export function ProtocolBadge({ protocol, className }: { protocol: ProtocolId; className?: string }) {
  const meta = protocols[protocol]
  return (
    <Badge variant="outline" className={cn('h-5 gap-1 px-1.5 text-[10px] font-normal', className)}>
      <ProtocolIcon protocol={protocol} className="size-3.5" />
      {meta.name}
    </Badge>
  )
}

/** TokenRef → the TokenMeta shape the shared token components take. */
export const asMeta = (token: TokenRef | undefined, chainId: number): TokenMeta | undefined =>
  token ? { chainId, address: token.address as TokenMeta['address'], symbol: token.symbol, decimals: token.decimals, logo_uri: token.logo } : undefined
