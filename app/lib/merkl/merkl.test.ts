import { describe, expect, it } from 'vitest'
import type { MerklOpportunity } from './api'
import { indexOpportunities, marketRewards } from './hooks'

const usdc = { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as const, chainId: 8453, symbol: 'USDC', decimals: 6 }
const opp = (over: Partial<MerklOpportunity>): MerklOpportunity => ({
  id: '1', chainId: 8453, type: 'MORPHOSUPPLY', action: 'LEND', identifier: '0x54cf9Be57FDfa6457a660991907434ff9d295c46',
  name: 'Supply USDC on USDe/USDC 91.5%', status: 'LIVE', apr: 2, rewardsRecord: { breakdowns: [{ token: usdc, value: 1 }] }, ...over,
})
const marketId = '0x54cf9be57fdfa6457a660991907434ff9d295c465a603a50126ff647d50b7354'

describe('Merkl opportunity index', () => {
  it('matches a market by the first 20 bytes of its id, per side, APR as a ratio', () => {
    const index = indexOpportunities([opp({}), opp({ id: '2', type: 'MORPHOBORROW', apr: 1.5 })])
    expect(marketRewards(index, 8453, marketId, 'supply').apr).toBeCloseTo(0.02)
    expect(marketRewards(index, 8453, marketId, 'borrow').apr).toBeCloseTo(0.015)
    expect(marketRewards(index, 1, marketId, 'supply').campaigns).toHaveLength(0)
  })
  it('keeps whitelist campaigns out of the open APR', () => {
    const index = indexOpportunities([opp({ identifier: '0x54cf9Be57FDfa6457a660991907434ff9d295c46WHITELIST_CAMPAIGN' })])
    const r = marketRewards(index, 8453, marketId, 'supply')
    expect(r.campaigns[0]!.restricted).toBe(true)
    expect(r.openApr).toBe(0)
    expect(r.apr).toBeCloseTo(0.02)
  })
  it('indexes vault campaigns by address and ignores "any market" and ended ones', () => {
    const vault = '0xb1E80387EbE53Ff75a89736097D34dC8D9E9045B'
    const index = indexOpportunities([
      opp({ type: 'MORPHOVAULT', identifier: vault }),
      opp({ id: '3', type: 'MORPHOSUPPLY_SINGLETOKEN', identifier: '0xEE8c0E9f1BFFb4Eb878d8f15f368A02a35481242' }),
      opp({ id: '4', status: 'PAST' }),
    ])
    expect(index.vaults.get(`8453:${vault.toLowerCase()}`)).toHaveLength(1)
    expect(index.markets.size).toBe(0)
  })
})
