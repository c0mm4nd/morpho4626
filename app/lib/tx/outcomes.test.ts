import { describe, expect, it } from 'vitest'
import { WAD, WARNING } from '../pool/math'
import { checkOutcomes } from './outcomes'

describe('confirmed outcomes in base units', () => {
  it.each([
    ['sharesReceived', -1n], ['sharesSpent', 1n], ['assetsReceived', -1n],
    ['debtAfter', 10n], ['repayAll', 10n],
  ] as const)('accepts improvement and the exact boundary for %s', (field, change) => {
    const compare = (after?: bigint) => () => checkOutcomes({ [field]: 10000n }, { [field]: after })
    expect(compare(10000n)).not.toThrow()
    expect(compare(10000n - change * 10n)).not.toThrow()
    expect(compare(10000n + change)).not.toThrow()
    expect(compare(10000n + change + (change > 0n ? 1n : -1n))).toThrow()
    expect(compare()).toThrow()
  })
  it('never rounds the allowed loss up or offsets a loss with a different gain', () => {
    expect(() => checkOutcomes({ sharesReceived: 9999n, assetsReceived: 100n },
      { sharesReceived: 9998n, assetsReceived: 200n })).toThrow(/Share/)
    expect(() => checkOutcomes({ debtAfter: 0n }, { debtAfter: 1n })).toThrow(/Debt/)
  })
  it('enforces relative HF and both absolute thresholds independently', () => {
    const check = (a: bigint, b: bigint) => () => checkOutcomes({ health: a }, { health: b })
    expect(check(WAD, WARNING)).not.toThrow()
    expect(check(WARNING, WARNING - 1n)).toThrow()
    expect(check(WAD + 1n, WAD)).not.toThrow()
    expect(check(WAD, WAD - 1n)).toThrow()
    expect(check(2n * WAD, 19998n * WAD / 10000n)).not.toThrow()
    expect(check(2n * WAD, 19998n * WAD / 10000n - 1n)).toThrow()
  })
})
