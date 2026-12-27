import { NetworkLabel } from '@/components/filters/NetworkSelect'
import { useAccount, useChainId, useSwitchChain } from 'wagmi'
import { toast } from 'sonner'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export function ChainSwitcher() {
  const { chainId } = useAccount()
  const selectedChainId = useChainId()
  const { chains, switchChain, isPending } = useSwitchChain()
  const current = chains.find((chain) => chain.id === (chainId ?? selectedChainId))

  return (
    <Select
      value={current ? String(current.id) : ''}
      disabled={isPending}
      onValueChange={(id) => switchChain({ chainId: Number(id) }, {
        onError: () => toast.error('Could not switch networks. Check your wallet and try again.'),
      })}
    >
      <SelectTrigger size="sm" aria-label="Network" className="h-8 min-w-0 gap-1 px-2 text-xs">
        <SelectValue placeholder="Switch network" />
      </SelectTrigger>
      <SelectContent className="z-[250]">
        {chains.map((chain) => (
          <SelectItem key={chain.id} value={String(chain.id)}><NetworkLabel chainId={chain.id} /></SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
