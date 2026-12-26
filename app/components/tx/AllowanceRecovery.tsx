import { useQuery } from '@tanstack/react-query'
import { erc4626Abi, isAddress, type Address } from 'viem'
import { useAccount, usePublicClient, useReadContract } from 'wagmi'
import { verifiedPoolAsset } from '@/lib/pool/read'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import { vaultBundler } from '@/lib/vault/shareProtection'
import { RevokeAllowance } from './RevokeAllowance'

// A directory outage can prevent the entire panel from mounting. Resolve the
// addresses separately, without the listing, multicall, price or position data.
export function PoolAllowanceRecovery({ chainId, protocol, parts }: {
  chainId: number; protocol: 'spark' | 'aave'; parts: string[]
}) {
  const [pool, asset] = parts
  const { address } = useAccount()
  const client = usePublicClient({ chainId })
  const flow = useTxFlow(chainId)
  const verified = useQuery({
    queryKey: ['revoke-pool', chainId, protocol, pool, asset, address],
    enabled: !!address && !!client && !!pool && !!asset && isAddress(pool) && isAddress(asset),
    queryFn: () => verifiedPoolAsset(client!, chainId, protocol, pool as Address, asset as Address, address!),
  })
  return verified.data && <RevokeAllowance chainId={chainId} flow={flow} token={verified.data.asset}
    spender={verified.data.pool} label={`${asset} → ${pool}`} />
}

export function VaultAllowanceRecovery({ chainId, vault }: { chainId: number; vault: Address }) {
  const flow = useTxFlow(chainId)
  const { address: account } = useAccount()
  const { data: asset } = useReadContract({ chainId, account, address: vault, abi: erc4626Abi, functionName: 'asset' })
  const adapter = vaultBundler(chainId)?.generalAdapter1
  return <>
    <RevokeAllowance chainId={chainId} flow={flow} token={asset} spender={vault} label={`${asset} → ${vault}`} />
    {adapter && <>
      <RevokeAllowance chainId={chainId} flow={flow} token={asset} spender={adapter} label={`${asset} → GeneralAdapter1`} />
      <RevokeAllowance chainId={chainId} flow={flow} token={vault} spender={adapter} label={`${vault} → GeneralAdapter1`} />
    </>}
  </>
}
