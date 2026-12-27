import { describe, expect, it } from 'vitest'
import { supportsAtomic } from '../tx/atomic'
import { walletRoutes } from './useLeverageWallet'

describe('Ethereum leverage entry points', () => {
  it('hides restricted markets until the connected wallet is checked', () => {
    const hidden = { aave: false, spark: false, fluid: false, atomic: false, partialOnly: false }
    expect(walletRoutes(false, false, true)).toEqual(hidden)
    expect(walletRoutes(true, false, undefined)).toEqual(hidden)
  })

  it.each([
    ['ready', false, false],
    ['unsupported', false, false],
    ['supported', true, false],
    ['supported', false, true],
  ] as const)('filters %s capabilities with session disabled = %s', (status, disabled, atomic) => {
    const supported = supportsAtomic({ '0x1': { atomic: { status } } }, 1)
    expect(walletRoutes(true, disabled, supported)).toEqual({
      fluid: atomic, spark: atomic, aave: true, partialOnly: !atomic, atomic,
    })
  })
})
