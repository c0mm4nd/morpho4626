import { describe, expect, it } from 'vitest'
import { summarizeOther, type PositionResult, type Holding } from './other'

const debt = (health?: bigint): Holding => ({
  label: 'Core', health,
  balances: [{ side: 'Borrowed', amount: 3n, decimals: 6, symbol: 'USDC', marketKey: 'aave:1:pool:asset' }],
})
const source = (holdings: Holding[], over: Partial<PositionResult> = {}): PositionResult => ({
  protocol: 'aave', chainId: 1, kind: 'both', pending: false, failed: false, data: { holdings }, ...over,
})

describe('other protocol completeness', () => {
  it('keeps independent account health and deduplicates filter keys', () => {
    const r = summarizeOther([source([debt(3n), debt(0n)])])
    expect(r.lowest).toBe(0n)
    expect(r.marketKeys.size).toBe(1)
    expect(r.issues).toEqual([])
  })
  it('unknown debt health suppresses a healthy minimum', () => {
    const r = summarizeOther([source([debt(2n), debt()])])
    expect(r.healthUnknown).toBe(true)
    expect(r.lowest).toBeUndefined()
  })
  it('paused discovery is pending even without any rows', () => {
    const r = summarizeOther([source([], { data: undefined, pending: true })])
    expect(r.pending && r.healthPending).toBe(true)
    expect(r.issues).toEqual([])
  })
  it('failed discovery does not discard known positions', () => {
    const r = summarizeOther([source([debt(3n)]), source([], { failed: true, data: undefined })])
    expect(r.marketKeys.size).toBe(1)
    expect(r.healthUnknown).toBe(true)
    expect(r.issues).toEqual([1])
  })
  it('unreadable vault assets preserve ownership without affecting debt', () => {
    const vault: Holding = { label: 'Savings', balances: [{ side: 'Deposited', amount: null, decimals: 6, symbol: 'USDC', depositKey: 'spark:1:vault' }] }
    const r = summarizeOther([source([debt(4n)]), source([vault], { protocol: 'spark', kind: 'deposits' })])
    expect(r.lowest).toBe(4n)
    expect(r.depositKeys.has('spark:1:vault')).toBe(true)
    expect(r.issues).toEqual([1])
  })
  it('partial responses and stale cached failures cannot give an all clear', () => {
    for (const over of [{ failed: true }, { data: { holdings: [debt(4n)], partial: true } }]) {
      expect(summarizeOther([source([debt(4n)], over)]).healthUnknown).toBe(true)
    }
  })
})
