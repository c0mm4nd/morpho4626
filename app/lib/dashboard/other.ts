import type { ProtocolId } from '@/lib/protocols/types'

export type Side = 'Supplied' | 'Collateral' | 'Borrowed' | 'Deposited'
export type Balance = {
  asset?: string
  logo?: string
  side: Side
  symbol: string
  /** Null means a known position with an unreadable amount. */
  amount: bigint | null
  decimals: number
  marketKey?: string
  depositKey?: string
  href?: string
}
export type Holding = {
  label: string
  balances: Balance[]
  /** One WAD-scaled health factor per pool, EVC account, NFT or isolated market. */
  health?: bigint
  reason?: string
}
export type PositionSource = {
  protocol: Exclude<ProtocolId, 'morpho'>
  chainId: number
  kind: 'markets' | 'deposits' | 'both'
}
export type Discovery = { holdings: Holding[]; partial?: boolean }
export type PositionResult = PositionSource & { data?: Discovery; pending: boolean; failed: boolean }

export function healthNotice(group: PositionSource & { incomplete: boolean }, holding: Holding) {
  if (!group.incomplete) return
  if (group.protocol === 'spark' || group.protocol === 'aave') {
    return holding.health == null ? 'Pool data incomplete' : 'Pool HF · balances may be incomplete'
  }
  if (group.protocol === 'euler') return 'Account data incomplete'
}

export function summarizeOther(results: PositionResult[]) {
  const marketKeys = new Set<string>()
  const depositKeys = new Set<string>()
  let lowest: bigint | undefined
  let unknown = false
  const issues: number[] = []
  const groups = results.map((source, i) => {
    const holdings = source.data?.holdings ?? []
    let incomplete = source.failed || source.data?.partial || (!source.pending && !source.data)
    for (const holding of holdings) {
      const debt = holding.balances.some((b) => b.side === 'Borrowed')
      for (const b of holding.balances) {
        if (b.marketKey) marketKeys.add(b.marketKey)
        if (b.depositKey) depositKeys.add(b.depositKey)
        if (b.amount == null) incomplete = true
      }
      if (debt && (holding.health == null || holding.reason)) incomplete = true
      if (debt && holding.health != null && (lowest == null || holding.health < lowest)) lowest = holding.health
    }
    if (incomplete) {
      issues.push(i)
      if (source.kind !== 'deposits') unknown = true
    }
    return { ...source, holdings, incomplete }
  })
  return {
    groups, issues, marketKeys, depositKeys,
    pending: results.some((r) => r.pending),
    healthPending: results.some((r) => r.pending && r.kind !== 'deposits'),
    healthUnknown: unknown,
    lowest: unknown ? undefined : lowest,
  }
}
