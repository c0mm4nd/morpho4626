import { expect, it } from 'vitest'
import { roundingRisk, shareLimits } from './shareProtection'

it('compares rounding loss at inclusive 0.1% and 1% thresholds in integer units', () => {
  expect(roundingRisk(10000n, 9991n)).toBeUndefined()
  expect(roundingRisk(10000n, 9990n)).toBe('warn')
  expect(roundingRisk(10000n, 9901n)).toBe('warn')
  expect(roundingRisk(10000n, 9900n)).toBe('block')
  expect(roundingRisk(100n, 98n)).toBe('block')
  expect(roundingRisk(10n ** 30n, 999n * 10n ** 27n + 1n)).toBeUndefined()
})

it('matches GA1 ceil on deposits and floor on both exits at one base unit either side of the bound', () => {
  const q = { assets: 20000n, shares: 30000n, redeemable: 20000n, nextAssets: 0n }
  const ray = 10n ** 27n
  const limit = (operation: 'deposit' | 'withdraw' | 'redeem') => shareLimits({ ...q, operation }, 40000n).price
  expect((q.assets * ray + 29996n) / 29997n).toBeLessThanOrEqual(limit('deposit'))
  expect((q.assets * ray + 29995n) / 29996n).toBeGreaterThan(limit('deposit'))
  expect(q.assets * ray / 30003n).toBeGreaterThanOrEqual(limit('withdraw'))
  expect(q.assets * ray / 30004n).toBeLessThan(limit('withdraw'))
  expect(19998n * ray / q.shares).toBeGreaterThanOrEqual(limit('redeem'))
  expect(19997n * ray / q.shares).toBeLessThan(limit('redeem'))
})

it('does not leak base units when asset and share decimals differ by twelve', () => {
  const assets = 10000000n, shares = 8919371777868714162n
  const ray = 10n ** 27n
  const { price } = shareLimits({ operation: 'deposit', assets, shares, nextAssets: assets, redeemable: assets }, 0n)
  const rejected = shares - shares / 10000n - 1n
  expect((assets * ray + rejected - 1n) / rejected).toBeGreaterThan(price)
  expect((assets * ray + shares - 1n) / shares).toBeLessThanOrEqual(price)
})

it('shows the first executable sUSDC share count even when adjacent counts have the same E27 price', () => {
  const assets = 10000000n, shares = 8919361904553155080n
  const quote = shareLimits({ operation: 'deposit', assets, shares, redeemable: assets, nextAssets: assets }, 0n)
  const theoretical = shares - shares / 10000n
  expect(quote.minimumShares).toBe(theoretical + 1315n)
  const price = (n: bigint) => (assets * 10n ** 27n + n - 1n) / n
  expect(price(quote.minimumShares!)).toBe(quote.price)
  expect(price(quote.minimumShares! - 1n)).toBeGreaterThan(quote.price)
})
