import { erc4626Abi, getAddress, isAddress } from 'viem'
import { useAccount, useReadContract } from 'wagmi'
import type { EarnRow } from '@/lib/protocols/earn'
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
  const flow = useTxFlow(chainId)
  if (!isAddress(pool) || !isAddress(asset)) return <p>Cannot verify this pool and reserve.</p>
  return <RevokeAllowance chainId={chainId} flow={flow} token={asset} spender={pool}
    registry={protocol} label={`${asset} → ${pool}`} />
}

// Only directory rows can reach this path. Do not discover spenders by
// calling asset() on an address from a URL.
export function VaultAllowanceRecovery({ row }: { row: EarnRow }) {
  const { chainId, address: vault } = row
  const flow = useTxFlow(chainId)
  const { address: account } = useAccount()
  const underlying = useReadContract({ chainId, account, address: vault, abi: erc4626Abi, functionName: 'asset' })
  const asset = underlying.data
  if (underlying.isError || (asset && row.asset && row.asset.address.toLowerCase() !== asset.toLowerCase())) {
    return <p>Cannot verify the vault asset. Allowance recovery is unavailable.</p>
  }
  if (!asset) return null
  const adapter = vaultBundler(chainId)?.generalAdapter1
  return <>
    <RevokeAllowance chainId={chainId} flow={flow} token={asset} spender={vault} label={`${asset} → ${vault}`} />
    {adapter && <>
      <RevokeAllowance chainId={chainId} flow={flow} token={asset} spender={adapter} label={`${asset} → GeneralAdapter1`} />
      <RevokeAllowance chainId={chainId} flow={flow} token={vault} spender={adapter} label={`${vault} → GeneralAdapter1`} />
    </>}
  </>
}
