import { useState } from 'react'
import { getAddress } from 'viem'
import { useAccount, usePublicClient } from 'wagmi'
import { AddressLink } from '@/components/data/display'
import { VaultActionPanel } from '@/components/vault/VaultActionPanel'
import { useLiveQuote } from '@/lib/tx/guarded'
import type { EarnRow } from '@/lib/protocols/earn'
import { readEarn, rebuildEarn } from '@/lib/vault/earnActions'
import { asMeta } from './ProtocolBadge'

export function EarnActionPanel({ row }: { row: EarnRow }) {
  const { chainId, address: vault, kind, asset } = row
  const { address: user } = useAccount()
  const client = usePublicClient({ chainId })
  const [subId, setSubId] = useState(0)
  const target = user && asset && { vault, asset: getAddress(asset.address), decimals: asset.decimals, kind, user, subId }
  const query = useLiveQuote(['earn-action', chainId, target], !!target, () => readEarn(client!, target!))
  const state = query.data
  if (!asset) return <p>Asset data unavailable. Transactions disabled.</p>
  const accountPicker = (running: boolean) => row.protocol === 'euler' && user && (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <label>
        EVC account
        <select disabled={running} className="ml-2 rounded border bg-background p-1" value={subId} onChange={e => setSubId(Number(e.target.value))}>
          {Array.from({ length: 256 }, (_, id) => <option key={id} value={id}>{id ? `Sub-account ${id}` : 'Wallet'}</option>)}
        </select>
      </label>
      {state && <AddressLink chainId={chainId} address={state.owner} />}
    </div>
  )
  return (
    <VaultActionPanel key={`${user}-${subId}`} chainId={chainId}
      detail={{ ...state, vault, user, asset: getAddress(asset.address), assetToken: asMeta(asset), apy: { one_day: row.apy } }}
      live={{ ...query, accountPicker, rebuild: (input) => rebuildEarn(client!, target!, input) }} />
  )
}
