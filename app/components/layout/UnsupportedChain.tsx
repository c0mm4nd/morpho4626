import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { chains } from '@/lib/wagmi'

export function UnsupportedChain({ chainId }: { chainId: number }) {
  return (
    <Card className="items-center gap-2 border-dashed py-16 text-center shadow-none">
      <p className="text-sm font-medium">Chain {Number.isFinite(chainId) ? chainId : '—'} is not supported</p>
      <p className="max-w-md text-xs text-muted-foreground">Supported: {chains.map((c) => c.name).join(', ')}.</p>
      <Button asChild size="sm" variant="outline" className="mt-2"><Link to="/markets">Back to markets</Link></Button>
    </Card>
  )
}

export function MorphoUnavailable({ chainId }: { chainId: number }) {
  const name = chains.find((c) => c.id === chainId)?.name
  return (
    <Card className="items-center gap-2 border-dashed py-16 text-center shadow-none">
      <p className="text-sm font-medium">Morpho is unavailable on {name}</p>
      <p className="text-xs text-muted-foreground">Morpho markets, vaults and leverage are unavailable on this network.</p>
      <Button asChild size="sm" variant="outline"><Link to={`/markets?network=${chainId}`}>View other protocols</Link></Button>
    </Card>
  )
}
