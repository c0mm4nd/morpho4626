import { AccrualPosition, Market, MarketParams } from '@morpho-org/blue-sdk'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { planVaultAction } from '@/lib/vault/vaultActions'
import { fmt } from '../format'
import { satisfiesDepositRiskConstraints } from '../leverage/risk'
import { guardedSteps } from '../tx/guarded'
import { healthAccepted } from '../tx/health'
import { checkOutcomes } from '../tx/outcomes'
import { blueBorrow, maxAmount, planMarketAction } from './marketActions'

const user = '0x1111111111111111111111111111111111111111' as Address
const morpho = '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb' as Address
const params = new MarketParams({
  loanToken: '0x2222222222222222222222222222222222222222', collateralToken: '0x3333333333333333333333333333333333333333',
  oracle: '0x4444444444444444444444444444444444444444', irm: '0x5555555555555555555555555555555555555555', lltv: 800000000000000000n,
})

function position(p: { collateral?: bigint; borrowShares?: bigint; supplyShares?: bigint } = {}) {
  const market = new Market({
    params, price: 10n ** 36n, fee: 0n, lastUpdate: 1n,
    totalSupplyAssets: 10_000n, totalSupplyShares: 10_000_000_000n, totalBorrowAssets: 5_000n, totalBorrowShares: 5_000_000_000n,
  })
  return new AccrualPosition({ user, collateral: p.collateral ?? 0n, borrowShares: p.borrowShares ?? 0n, supplyShares: p.supplyShares ?? 0n }, market)
}
const base = { user, morpho, isMax: false, loanBalance: 1_000n, collateralBalance: 1_000n }
const kinds = (steps: { kind: string; label: string }[]) => steps.map((s) => `${s.kind}:${s.label}`)

describe('market actions', () => {
  it('approves exactly then supplies, and previews the new supply', () => {
    const plan = planMarketAction({ ...base, action: 'supply', position: position(), amount: 500n })
    expect(kinds(plan.steps)).toEqual(['approve:Approve loan token', 'call:Supply'])
    expect(plan.steps[0]!.kind === 'approve' && plan.steps[0]!.amount).toBe(500n)
    expect(plan.next?.supplyAssets).toBe(500n)
  })

  it('rejects amounts above balances and liquidity', () => {
    expect(planMarketAction({ ...base, action: 'supply', position: position(), amount: 1_001n }).error).toMatch(/balance/)
    expect(planMarketAction({ ...base, action: 'borrow', position: position({ collateral: 100_000n }), amount: 6_000n }).error).toMatch(/liquidity/)
  })

  it('blocks borrows and collateral withdrawals past LLTV', () => {
    const levered = position({ collateral: 1_000n, borrowShares: 700_000_000n })
    expect(planMarketAction({ ...base, action: 'borrow', position: levered, amount: 200n }).error).toMatch(/LLTV|liquidatable/)
    expect(planMarketAction({ ...base, action: 'withdrawCollateral', position: levered, amount: 200n }).error).toMatch(/liquidatable/)
    expect(maxAmount('borrow', levered)).toBe(100n)
  })

  it('binds Blue and leverage borrow amounts independently of existing interest', () => {
    const p = position({ collateral: 10000n, borrowShares: 2000000000n })
    const plan = planMarketAction({ ...base, action: 'borrow', amount: 3000n, position: p })
    expect(plan.borrow).toMatchObject({ existing: 2000n, principal: 3000n, fees: 0n })
    const confirmed = blueBorrow(p, 3000n, 5000n)
    expect(() => checkOutcomes(confirmed, blueBorrow(p, 3001n, 5001n))).toThrow(/principal/)
    expect(() => checkOutcomes(confirmed, blueBorrow({ borrowShares: p.borrowShares, borrowAssets: 2002n }, 3000n, 5002n))).not.toThrow()
    expect(() => checkOutcomes(confirmed, blueBorrow({ borrowShares: p.borrowShares, borrowAssets: 2003n }, 3000n, 5003n))).toThrow(/interest/)
  })

  it('repays and withdraws everything by shares when MAX is used', () => {
    const repay = planMarketAction({ ...base, action: 'repay', position: position({ collateral: 1_000n, borrowShares: 300_000_000n }), amount: 300n, isMax: true })
    const call = repay.steps[1]!
    expect(call.kind === 'call' && call.call.args?.slice(1, 3)).toEqual([0n, 300_000_000n])
    expect(repay.steps[0]!.kind === 'approve' && repay.steps[0]!.amount).toBeGreaterThanOrEqual(300n)
    expect(repay.next?.borrowShares).toBe(0n)

    const withdraw = planMarketAction({ ...base, action: 'withdraw', position: position({ supplyShares: 400_000_000n }), amount: 400n, isMax: true })
    const w = withdraw.steps[0]!
    expect(w.kind === 'call' && w.call.args?.slice(1, 3)).toEqual([0n, 400_000_000n])
  })

  it('does not mutate the live position when previewing collateral', () => {
    const live = position()
    planMarketAction({ ...base, action: 'supplyCollateral', position: live, amount: 500n })
    planMarketAction({ ...base, action: 'supplyCollateral', position: live, amount: 500n })
    expect(live.collateral).toBe(0n)
  })
})

describe('Blue USDC / aguaUSDCgc on the Osaka fork at Ethereum block 26716021', () => {
  // Accrued market and position after the 1 USDC wallet + 2 USDC flash loan scenario.
  const position = new AccrualPosition({
    user, collateral: 2853134287204186919n, borrowShares: 1949706959292n, supplyShares: 488344412934n,
  }, {
    params: {
      loanToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', collateralToken: '0xa98b4A70E17e55045CDE4972B95Bc2E8CEC22a0F',
      oracle: '0x47c1699bcef8944DA8B6a687c0FC22dD49b143A3', irm: '0x870aC11D48B15DB9a138Cf899d20F13F79Ba00BC',
      lltv: 915000000000000000n,
    },
    totalSupplyAssets: 6278138893665n, totalSupplyShares: 6131787954522539714n,
    totalBorrowAssets: 5614385626954n, totalBorrowShares: 5472882919605598518n,
    lastUpdate: 1798327782n, fee: 0n, price: 1051536640000000000000000n,
  })

  it.each([['borrow', 650000n], ['withdrawCollateral', 700000000000000000n]] as const)(
    'requires consent before %s and rechecks health immediately before signing', async (action, amount) => {
      expect(position.market.id).toBe('0x167f1d100200e7b7348a82f81e556f4f6c0271d79532073e57630ad9781a9ec8')
      const plan = planMarketAction({ ...base, position, action, amount })
      expect(fmt.hf(position.healthFactor)).toBe('1.37')
      expect(fmt.hf(plan.health)).toBe('1.035')
      expect(plan.warning).toBe(true)
      let fresh = plan
      const rebuild = async () => fresh
      expect(guardedSteps(plan, rebuild)).toEqual([])
      expect(guardedSteps(plan, rebuild, plan.health! + 1n)).toEqual([])
      const [task] = guardedSteps(plan, rebuild, plan.health)
      if (task?.kind !== 'task') throw Error('Missing refresh')
      const [step] = await task.run() || []
      if (step?.kind !== 'call' || !step.beforeSign) throw Error('Missing signing guard')
      await step.beforeSign()
      fresh = { ...plan, health: plan.health! - plan.health! / 10000n - 1n }
      await expect(step.beforeSign()).rejects.toThrow(/Health/)
      const unsafe = planMarketAction({ ...base, position, action, amount: action === 'borrow' ? 800000n : 800000000000000000n })
      expect(unsafe.steps).toEqual([])
      expect(unsafe.error).toBeDefined()
    })

  it('keeps leverage limits independent of liquidation risk consent', () => {
    const next = position.borrow(650000n, 0n).position
    const health = next.healthFactor!
    expect(satisfiesDepositRiskConstraints(next, { minHealthAfter: 10n ** 18n })).toBe(true)
    expect(healthAccepted(health)).toBe(false)
    expect(healthAccepted(health, health)).toBe(true)
    expect(satisfiesDepositRiskConstraints(next, { minHealthAfter: health + 1n })).toBe(false)
  })

  it('appends one exact revoke for buffered Max repayment only', () => {
    const input = { ...base, position, action: 'repay' as const, loanBalance: 3000000n }
    const max = planMarketAction({ ...input, amount: position.borrowAssets, isMax: true })
    expect(max.steps).toMatchObject([
      { kind: 'approve', amount: 2002118n },
      { kind: 'call', call: { functionName: 'repay', args: [expect.anything(), 0n, position.borrowShares, user, '0x'] } },
      { kind: 'approve', exact: true, amount: 0n, token: position.market.params.loanToken, spender: morpho },
    ])
    expect(planMarketAction({ ...input, amount: 1000000n }).steps).toHaveLength(2)
  })
})

describe('vault actions', () => {
  const vault = '0x6666666666666666666666666666666666666666' as Address
  const asset = '0x7777777777777777777777777777777777777777' as Address
  it('deposits with an exact approval, redeems all shares on MAX, and respects liquidity', () => {
    const deposit = planVaultAction({ action: 'deposit', vault, asset, user, amount: 100n, isMax: false, assetBalance: 100n })
    expect(kinds(deposit.steps)).toEqual(['approve:Approve asset', 'call:Deposit'])
    const all = planVaultAction({ action: 'withdraw', vault, asset, user, amount: 50n, isMax: true, userAssets: 50n, shares: 49n, maxWithdraw: 50n })
    expect(all.steps[0]!.kind === 'call' && all.steps[0]!.call.functionName).toBe('redeem')
    expect(planVaultAction({ action: 'withdraw', vault, asset, user, amount: 40n, isMax: false, userAssets: 50n, maxWithdraw: 30n }).error).toMatch(/liquidity/)
  })
})

describe('full repay allowance', () => {
  it('caps the interest buffer at the wallet balance so an exact balance still repays in full', () => {
    const p = position({ collateral: 1_000n, borrowShares: 300_000_000n })
    const plan = planMarketAction({ ...base, action: 'repay', position: p, amount: 300n, isMax: true, loanBalance: 300n })
    expect(plan.error).toBeUndefined()
    expect(plan.steps[0]!.kind === 'approve' && plan.steps[0]!.amount).toBe(300n)
  })
})

describe('repay buffer rounding', () => {
  it('never exceeds 10 bps over the owed assets', () => {
    for (const shares of [300_000_000n, 1_000_000_000n, 20_000_015_000_000n]) {
      const p = position({ collateral: 10n ** 9n, borrowShares: shares })
      const owed = p.market.toBorrowAssets(shares, 'Up')
      const plan = planMarketAction({ ...base, action: 'repay', position: p, amount: owed, isMax: true, loanBalance: 10n ** 12n })
      const approved = plan.steps[0]!.kind === 'approve' ? plan.steps[0]!.amount : 0n
      expect(approved).toBeGreaterThanOrEqual(owed)
      expect((approved - owed) * 10_000n).toBeLessThanOrEqual(owed * 10n)
    }
  })
})

describe('preview near the liquidation line', () => {
  it('flags the last basis points of margin as a change and shows them', async () => {
    const { positionRows } = await import('@/components/blue/MarketActionPanel')
    const lltv = 915000000000000000n
    const params915 = new MarketParams({ ...params, lltv })
    const market = new Market({
      params: params915, price: 10n ** 36n, fee: 0n, lastUpdate: 1n,
      totalSupplyAssets: 10_000_000n, totalSupplyShares: 10_000_000_000_000n, totalBorrowAssets: 915_000n, totalBorrowShares: 915_000_000_000n,
    })
    const before = new AccrualPosition({ user, collateral: 1_000_000n, borrowShares: 914_960_000_000n, supplyShares: 0n }, market)
    const after = new AccrualPosition({ user, collateral: 1_000_000n, borrowShares: 915_000_000_000n, supplyShares: 0n }, market)
    const detail = { loan: { address: params.loanToken, symbol: 'USDC', decimals: 6, logo_uri: undefined }, collateral: { address: params.collateralToken, symbol: 'X', decimals: 6, logo_uri: undefined } }
    const rows = positionRows(detail as never, before, after)
    const ltv = rows.find((r) => r.label === 'LTV / LLTV')!
    expect(ltv.changed).toBe(true)
    expect(ltv.before).toBe('91.496% / 91.5%')
    expect(ltv.after).toBe('91.500% / 91.5%')
    expect(rows.find((r) => r.label === 'Health factor')!.changed).toBe(true)
  })
})

describe('health tone thresholds', () => {
  it('uses exact WAD comparisons', async () => {
    const { healthTone } = await import('@/components/data/display')
    expect(healthTone(1_499_999_999_999_999_999n)).toBe('warning')
    expect(healthTone(1_500_000_000_000_000_000n)).toBe('success')
    expect(healthTone(1_099_999_999_999_999_999n)).toBe('destructive')
  })
})

describe('changes hidden by rounding', () => {
  it('shows extra decimals when a real change would otherwise render identically', async () => {
    const { positionRows } = await import('@/components/blue/MarketActionPanel')
    const params915 = new MarketParams({ ...params, lltv: 915000000000000000n })
    const market = new Market({
      params: params915, price: 10n ** 36n, fee: 0n, lastUpdate: 1n,
      totalSupplyAssets: 100_000_000n, totalSupplyShares: 100_000_000_000_000n, totalBorrowAssets: 9_150_000n, totalBorrowShares: 9_150_000_000_000n,
    })
    const before = new AccrualPosition({ user, collateral: 10_000_000n, borrowShares: 9_149_990_000_000n, supplyShares: 0n }, market) // 91.4999%
    const after = new AccrualPosition({ user, collateral: 10_000_000n, borrowShares: 9_150_000_000_000n, supplyShares: 0n }, market) // 91.5000%
    const detail = { loan: { symbol: 'USDC', decimals: 6 }, collateral: { symbol: 'X', decimals: 6 } }
    const ltv = positionRows(detail as never, before, after).find((r) => r.label === 'LTV / LLTV')!
    expect(ltv.changed).toBe(true)
    expect(ltv.before).not.toBe(ltv.after)
    expect(ltv.before).toBe('91.4999% / 91.5%')
    expect(ltv.after).toBe('91.5000% / 91.5%')
  })
})

describe('revealDifference', () => {
  it('adds decimals until a real change is visible', async () => {
    const { revealDifference } = await import('@/components/blue/MarketActionPanel')
    const { fmt } = await import('@/lib/format')
    const hf = (v: bigint, d: number) => fmt.hf(v, d)
    expect(revealDifference(1_000_001_092_897_369_286n, 1_000_000_000_000_000_000n, hf)).toEqual(['1.000001', '1.000000'])
    const ltv = (v: bigint, d: number) => fmt.ltv(v, undefined, d)
    expect(revealDifference(914_999_990_000_000_000n, 915_000_000_000_000_000n, ltv)).toEqual(['91.499999%', '91.500000%'])
  })
  it('shows the no-collateral-value sentinel instead of a 62-digit percentage', async () => {
    const { fmt } = await import('@/lib/format')
    expect(fmt.ltv(2n ** 256n - 1n)).toBe('∞ (no collateral value)')
  })
})
