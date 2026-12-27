import type { AccrualPosition } from '@morpho-org/blue-sdk'
import { fetchPosition } from '@morpho-org/blue-sdk-viem'
import type { Address, PublicClient } from 'viem'

type PositionAmounts = Pick<AccrualPosition, 'borrowShares' | 'collateral'>

// Accrued interest changes debt assets without changing the user's shares.
export function checkConfirmedPosition(confirmed: PositionAmounts, fresh: PositionAmounts) {
  if (confirmed.borrowShares !== fresh.borrowShares || confirmed.collateral !== fresh.collateral) {
    throw new Error('Borrow shares or collateral changed. Review the new position and confirm again.')
  }
}

// Read both fields in one call after any asynchronous quote, preview or simulation.
// The block used to build the plan may already be stale by the time it finishes.
export function positionGuard(client: PublicClient, chainId: number, user: Address,
  { market, borrowShares, collateral }: PositionAmounts & Pick<AccrualPosition, 'market'>) {
  return async () => {
    const latest = await fetchPosition(user, market.id, client, { chainId, blockTag: 'latest' })
    checkConfirmedPosition({ borrowShares, collateral }, latest)
  }
}
