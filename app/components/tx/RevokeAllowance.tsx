import { erc20Abi, formatUnits, zeroAddress, type Address } from 'viem'
import { useAccount, useReadContract } from 'wagmi'
import { Button } from '@/components/ui/button'
import type { useTxFlow } from '@/lib/tx/useTxFlow'

/** Remains usable even if the position, oracle, or vault preview cannot be read. */
export function RevokeAllowance({ chainId, token, spender, label, decimals, flow }: {
  chainId: number; token?: Address; spender?: Address; label: string; decimals?: number
  flow: ReturnType<typeof useTxFlow>
}) {
  const { address } = useAccount()
  const enabled = !!address && !!token && token !== zeroAddress && !!spender && spender !== zeroAddress
  const allowance = useReadContract({
    chainId, account: address, address: token, abi: erc20Abi, functionName: 'allowance',
    args: address && spender ? [address, spender] : undefined,
    query: { enabled, refetchInterval: 15_000, retry: 1 },
  })
  if (!enabled || flow.running || (!allowance.data && !allowance.isError)) return null
  const value = allowance.isError ? 'unknown' : decimals == null ? `${allowance.data} raw` : formatUnits(allowance.data!, decimals)
  return <Button className="h-auto w-full whitespace-normal break-all" variant="outline" size="sm"
    title={`Token ${token} · Spender ${spender}`} onClick={() => flow.run([{
      kind: 'approve', exact: true, amount: 0n, spender, token, label: `Revoke ${label} allowance`, standalone: true,
    }])}>Revoke allowance ({value} · {label})</Button>
}
