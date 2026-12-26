import { expect, it } from 'vitest'
import { bridgedAssets } from './savings'

it('converts bridged sUSDS using a ray and floors in USDS base units', () => {
  expect(bridgedAssets(10n ** 18n, 1121146883585812593775133628n)).toBe(1121146883585812593n)
  expect(bridgedAssets(1n, undefined)).toBeUndefined()
  expect(bridgedAssets(1n, 0n)).toBeUndefined()
})
