import { describe, expect, it } from 'vitest'
import { WAD, WARNING } from '../pool/math'
import { healthAccepted } from './health'
import { borrowOutcome, checkOutcomes } from './outcomes'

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
  it('uses only existing debt for interest and never nets new fees against it', () => {
    const loan = (existing: bigint, principal = 1000000000000n, fees = 100n) => ({
      borrow: borrowOutcome(existing, principal, existing + principal + fees, fees), debtAfter: existing + principal + fees,
      scaledPrincipal: 9000n, assetsReceived: principal,
    })
    const preview = loan(10000n)
    expect(() => checkOutcomes(preview, loan(10010n))).not.toThrow()
    expect(() => checkOutcomes(preview, loan(10011n))).toThrow(/interest/)
    expect(() => checkOutcomes(preview, loan(9999n, 1000000000000n, 101n))).toThrow(/fee/)
    expect(() => checkOutcomes(preview, { ...preview, debtAfter: preview.debtAfter + 1n })).toThrow(/Debt/)
    expect(() => checkOutcomes(preview, { ...preview, assetsReceived: preview.assetsReceived - 1n })).toThrow(/principal/)
    expect(() => checkOutcomes(preview, { ...preview, borrow: undefined })).toThrow(/principal/)
    for (const n of [999999999999n, 1000000000001n]) {
      expect(() => checkOutcomes(preview, loan(10000n, n))).toThrow(/principal/)
    }
  })

  it('requires explicit consent from 1.0 inclusive to 1.05 exclusive', () => {
    expect(healthAccepted(WARNING)).toBe(true)
    expect(healthAccepted(WARNING - 1n)).toBe(false)
    expect(healthAccepted(WAD)).toBe(false)
    expect(healthAccepted(WAD, WAD)).toBe(true)
    expect(healthAccepted(WAD - 1n, WAD - 1n)).toBe(false)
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
