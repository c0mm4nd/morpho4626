import { useQuery } from '@tanstack/react-query'
import { erc4626Abi, getAddress, isAddress, type Address } from 'viem'
import { useAccount, usePublicClient, useReadContract } from 'wagmi'
import { verifiedPoolAsset } from '@/lib/pool/read'
import { MOOLAH } from '@/lib/protocols/lista'
import type { LendingRow } from '@/lib/protocols/types'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import { vaultBundler } from '@/lib/vault/shareProtection'
import { RevokeAllowance } from './RevokeAllowance'

// Listed markets may support revocation even when the trading form is unavailable.
export function MarketAllowanceRecovery({ row }: { row: LendingRow }) {
  const { chainId, pool, loan, collateral, lista, fluid } = row
  const flow = useTxFlow(chainId)
  const spender = pool ?? (fluid ? getAddress(fluid.address) : lista ? MOOLAH[chainId]?.moolah
    : row.protocol === 'euler' ? getAddress(row.key.split(':')[2]!) : undefined)
  if (!spender) return null
  return <>
    <RevokeAllowance chainId={chainId} flow={flow} spender={spender}
      token={loan && getAddress(loan.address)} decimals={loan?.decimals}
      label={`${loan?.symbol ?? 'Loan'} → ${pool ? 'Pool' : spender}`} />
    {collateral && <RevokeAllowance chainId={chainId} flow={flow} spender={spender}
      token={getAddress(collateral.address)} decimals={collateral.decimals}
      label={`${collateral.symbol ?? 'Collateral'} → ${spender}`} />}
  </>
}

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
