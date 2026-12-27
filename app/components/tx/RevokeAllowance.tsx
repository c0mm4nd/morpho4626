import { erc20Abi, formatUnits, zeroAddress, type Address } from 'viem'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAccount, usePublicClient, useReadContract } from 'wagmi'
import { canRevoke, checkRegistry, registryKey, type Registry } from '@/lib/tx/spender'
import { Button } from '@/components/ui/button'
import type { useTxFlow } from '@/lib/tx/useTxFlow'

export function useRegistryCheck(chainId: number, token?: Address, spender?: Address, registry?: Registry) {
  const client = usePublicClient({ chainId })
  const { address } = useAccount()
  const target = token && spender && { chainId, token, spender }
  return useQuery({
    queryKey: registry && target ? registryKey(target, registry) : ['spender-registry', 'disabled'],
    enabled: !!client && !!registry && !!target && (!!address || registry === 'morpho'),
    queryFn: () => checkRegistry(client!, registry!, target!, address),
    retry: 1,
  })
}

/** Remains usable even if the position, oracle, or vault preview cannot be read. */
export function RevokeAllowance({ chainId, token, spender, label, decimals, flow, registry }: {
  chainId: number; token?: Address; spender?: Address; label: string; decimals?: number
  flow: ReturnType<typeof useTxFlow>; registry?: Registry
}) {
  const { address } = useAccount()
  const cache = useQueryClient()
  const check = useRegistryCheck(chainId, token, spender, registry)
  const verified = registry ? check.isSuccess && check.data
    : token && spender && canRevoke(cache, { chainId, token, spender })
  const enabled = !!verified && !!address && !!token && token !== zeroAddress && !!spender && spender !== zeroAddress
  const allowance = useReadContract({
    chainId, account: address, address: token, abi: erc20Abi, functionName: 'allowance',
    args: address && spender ? [address, spender] : undefined,
    query: { enabled, refetchInterval: 15_000, retry: 1 },
  })
  if (registry && address && spender && token && !verified && !check.isPending) {
    return <p>Cannot verify this spender. Allowance recovery is unavailable.</p>
  }
  if (!enabled || flow.running || allowance.isError || allowance.data == null || allowance.data <= 0n) return null
  const value = decimals == null ? `${allowance.data} raw` : formatUnits(allowance.data, decimals)
  return <Button className="h-auto w-full whitespace-normal break-all" variant="outline" size="sm"
    title={`Token ${token} · Spender ${spender}`} onClick={() => flow.run([{
      kind: 'approve', amount: 0n, spender, token, label: `Revoke ${label} allowance`, standalone: true,
    }])}>Revoke allowance ({value} · {label})</Button>
}
