import { VaultAllowanceRecovery } from '@/components/tx/AllowanceRecovery'
import { useState } from 'react'
import { getAddress } from 'viem'
import { useAccount } from 'wagmi'
import { AddressLink } from '@/components/data/display'
import { VaultActionPanel } from '@/components/vault/VaultActionPanel'
import type { EarnRow } from '@/lib/protocols/earn'
import { subAccount } from '@/lib/vault/earnActions'
import { asMeta } from './ProtocolBadge'

export function EarnActionPanel({ row }: { row: EarnRow }) {
  const { chainId, address: vault, kind, asset } = row
  const { address: user } = useAccount()
  const [subId, setSubId] = useState(0)
  if (!asset) return <><p>Asset data unavailable. Transactions disabled.</p><VaultAllowanceRecovery chainId={chainId} vault={vault} /></>
  const accountPicker = (running: boolean) => row.protocol === 'euler' && user && (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <label>
        EVC account
        <select disabled={running} className="ml-2 rounded border bg-background p-1" value={subId} onChange={e => setSubId(Number(e.target.value))}>
          {Array.from({ length: 256 }, (_, id) => <option key={id} value={id}>{id ? `Sub-account ${id}` : 'Wallet'}</option>)}
        </select>
      </label>
      <AddressLink chainId={chainId} address={subAccount(user, subId)} />
    </div>
  )
  return (
    <VaultActionPanel key={`${user}-${subId}`} chainId={chainId}
      detail={{ vault, user, asset: getAddress(asset.address), assetToken: asMeta(asset, row.chainId), apy: { one_day: row.apy } }}
      kind={kind} subId={subId} accountPicker={accountPicker} />
  )
}
