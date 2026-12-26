import { maxUint256, zeroAddress } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { checkPlan, guardedSteps } from '@/lib/tx/guarded'
import { planPool, poolMax, type PoolState } from './actions'
import { accountData, balance, RAY, reserveConfig, scaled, WAD } from './math'

function snapshot(modern: boolean): PoolState {
  const reserve = {
    ...reserveConfig((1n << 56n) | (1n << 58n)), unit: 100n, price: 100n,
    supplied: 10000n, collateral: true, debt: 4000n, stableDebt: 0n, ltv: 7500n, threshold: 8000n,
    modeBorrowable: true, isolationDebt: 0n,
  }
  return {
    isolation: 'legacy', modern, user: zeroAddress, pool: zeroAddress, asset: zeroAddress, wallet: 12000n, allowance: 0n, reserve, others: [],
    health: 2n * WAD, available: 3500n, liquidity: 13000n, supplyIndex: RAY, debtIndex: RAY,
    mode: 0, scaledSupply: reserve.supplied, scaledDebt: reserve.debt, totalScaledSupply: 20000n,
    totalScaledDebt: 8000n, stableTotal: 0n,
  }
}
const borrow = { action: 'borrow', amount: 100n, full: false } as const
const supply = { ...borrow, action: 'supply' } as const
const withdraw = { ...borrow, action: 'withdraw' } as const
const repay = { ...borrow, action: 'repay' } as const

describe.each([true, false])('Pool (Aave v3.5+ rounding = %s)', modern => {
  it('uses the weighted collateral threshold with the correct version of debt rounding', () => {
    const r = snapshot(modern).reserve
    const other = { ...r, supplied: 2500n, threshold: 7501n, price: 101n, debt: 1n }
    const a = accountData([r, other], modern)
    expect(a.debt).toBe(modern ? 4002n : 4001n)
    expect(a.threshold).toBe((80000000n + 2525n * 7501n) / 12525n)
    expect(a.health).toBe(modern ? ((80000000n + 2525n * 7501n) * WAD + 2001n) / 4002n / 10000n
      : ((12525n * a.threshold + 5000n) / 10000n * WAD + 2000n) / 4001n)
    expect(scaled(1n, 2n * RAY, modern, false)).toBe(modern ? 0n : 1n)
    expect(balance(1n, RAY + 1n, modern, true)).toBe(modern ? 2n : 1n)
  })

  it('bounds borrowing and withdrawals, including the two exact safety boundaries', () => {
    const s = snapshot(modern)
    const loan = planPool(s, borrow)
    expect(loan.next?.debt).toBe(4100n)
    expect(loan.borrow).toMatchObject({ existing: 4000n, principal: 100n, fees: 0n })
    expect(() => checkPlan(loan, { ...loan, debtAfter: 4101n })).toThrow(/Debt/)
    expect(planPool(s, { ...borrow, amount: 3501n }).steps).toEqual([])
    expect(poolMax(s, 'withdraw')).toBe(5000n)
    expect(planPool(s, { ...withdraw, amount: 4750n })).toMatchObject({ health: 105n * WAD / 100n, warning: false })
    expect(planPool(s, { ...withdraw, amount: 5000n })).toMatchObject({ health: WAD, warning: true })
    expect(planPool(s, { ...withdraw, amount: 5001n }).error).toMatch(/below/)
    expect(planPool(s, { ...withdraw, action: 'disable' }).error).toMatch(/below/)
    s.reserve.debt = s.scaledDebt = 0n
    s.health = maxUint256
    expect(poolMax(s, 'withdraw')).toBe(10000n)
    expect(planPool(s, { ...withdraw, amount: 10000n, full: true }).steps[0]).toMatchObject({ call: { args: [s.asset, maxUint256, s.user] } })
    expect(planPool(s, { ...withdraw, action: 'disable' }).steps[0]).toMatchObject({ call: { args: [s.asset, false] } })
    s.reserve.collateral = false
    expect(planPool(s, { ...withdraw, action: 'enable' }).steps[0]).toMatchObject({ call: { args: [s.asset, true] } })
  })

  it('builds exact supply, partial repay and bounded MAX repay with revoke', () => {
    const s = snapshot(modern)
    expect(planPool(s, supply).steps[0]).toMatchObject({ amount: 100n })
    expect(planPool(s, repay).steps).toMatchObject([{ amount: 100n }, { call: { args: [s.asset, 100n, 2n, s.user] } }, { amount: 0n }])
    const all = { ...repay, amount: 4999n, full: true }
    s.reserve.debt = s.scaledDebt = all.amount
    expect(planPool(s, all).steps).toMatchObject([
      { amount: 5003n }, { call: { args: [s.asset, maxUint256, 2n, s.user] } }, { amount: 0n },
    ])
    s.allowance = 5001n
    expect(planPool(s, all).steps[0]).toMatchObject({ amount: 5001n })
    s.wallet = 5000n
    expect(planPool(s, all).steps[0]).toMatchObject({ amount: 5000n })
    s.wallet = 4998n
    expect(planPool(s, all).steps).toEqual([])
    expect(planPool(s, { ...all, amount: 4997n }).steps).toEqual([])
  })

  it('blocks caps, pause, freeze, category, isolation ceiling and silo violations', () => {
    const s = snapshot(modern)
    const r = s.reserve
    for (const patch of [{ active: false }, { paused: true }, { frozen: true }, { supplyCap: 20099n }]) {
      expect(planPool({ ...s, reserve: { ...r, ...patch } }, supply).steps).toEqual([])
    }
    r.borrowCap = 8099n
    expect(planPool(s, borrow).error).toMatch(/cap/)
    r.borrowCap = 8100n
    s.mode = 2
    r.modeBorrowable = false
    expect(planPool(s, borrow).error).toMatch(/e-mode/)
    r.modeBorrowable = true
    s.others = [{ ...r, debt: 0n, ceiling: 1000n, isolationDebt: 901n }]
    expect(planPool(s, borrow).error).toMatch(/isolation/)
    r.borrowInIsolation = true
    expect(planPool(s, borrow).error).toMatch(/ceiling/)
    s.others[0]!.isolationDebt--
    expect(planPool(s, borrow).steps).toHaveLength(1)
    s.others = [{ ...r, siloed: true }]
    expect(planPool(s, borrow).error).toMatch(/Siloed/)
    s.others = [{ ...r, siloed: false }]
    r.siloed = true
    expect(planPool(s, borrow).error).toMatch(/Siloed/)
  })
})

it('rebuilds before approval and call, rejecting worse HF, changed amounts or stale limits', async () => {
  const s = snapshot(true)
  const plan = planPool(s, supply)
  const refresh = vi.fn(async () => planPool(s, supply))
  const [task] = guardedSteps(plan, refresh)
  if (task?.kind !== 'task') throw Error()
  const steps = await task.run()
  if (!steps || steps[1]?.kind !== 'approve' || steps[2]?.kind !== 'call') throw Error()
  await steps[1].beforeSign!()
  s.reserve.paused = true
  await expect(steps[2].beforeSign!()).rejects.toThrow(/paused/)
  expect(refresh).toHaveBeenCalledTimes(3)
  expect(() => checkPlan(plan, { ...plan, health: plan.health! * 9998n / 10000n })).toThrow(/Health/)
  expect(() => checkPlan(plan, { ...plan, confirmedAmount: 99n })).toThrow(/changed/)
})

it('decodes reserve bits in whole token units, keeping debt ceiling in cents', () => {
  const config = reserveConfig((6n << 48n) | (1n << 61n) | (1n << 62n) | (20n << 80n) | (50n << 116n) | (42n << 212n))
  expect(config).toMatchObject({ siloed: true, borrowInIsolation: true, ceiling: 42n, borrowCap: 20000000n, supplyCap: 50000000n })
})

it('ignores sufficient cash and wallet changes, but rechecks feasibility', () => {
  const s = snapshot(true)
  const preview = planPool(s, borrow)
  expect(() => checkPlan(preview, planPool({ ...s, wallet: 10n, liquidity: 100n }, borrow))).not.toThrow()
  expect(() => checkPlan(preview, planPool({ ...s, liquidity: 99n }, borrow))).toThrow(/liquidity/)
  expect(() => checkPlan(planPool(s, supply), planPool({ ...s, wallet: 100n }, supply))).not.toThrow()
  expect(() => checkPlan(planPool(s, supply), planPool({ ...s, wallet: 99n }, supply))).toThrow(/wallet/)
})

it('keeps an explicit repayment exact and the Max budget fixed across accrual', () => {
  const s = snapshot(true)
  const fixed = { ...repay, amount: s.reserve.debt }
  expect(planPool(s, fixed).steps[1]).toMatchObject({ call: { args: [s.asset, 4000n, 2n, s.user] } })
  const all = { ...fixed, full: true }
  const plan = planPool(s, all)
  s.debtIndex += RAY / 1000n
  s.reserve.debt = 4004n
  expect(() => checkPlan(plan, planPool(s, all, plan.approvalLimit))).not.toThrow()
  s.reserve.debt++
  expect(() => checkPlan(plan, planPool(s, all, plan.approvalLimit))).toThrow(/budget/)
})

it.each([false, true])('allows exits and collateral changes on frozen reserves (modern = %s)', modern => {
  const s = snapshot(modern)
  s.reserve.frozen = true
  expect(planPool(s, borrow).error).toMatch(/frozen/)
  expect(planPool(s, supply).error).toMatch(/frozen/)
  expect(planPool(s, repay).steps).toHaveLength(3)
  expect(planPool(s, withdraw).steps).toHaveLength(1)
  s.reserve.debt = s.scaledDebt = 0n
  expect(planPool(s, { ...withdraw, action: 'disable' }).steps).toHaveLength(1)
  s.reserve.collateral = false
  expect(planPool(s, { ...withdraw, action: 'enable' }).steps).toHaveLength(1)
  s.reserve.paused = true
  expect(planPool(s, withdraw).error).toMatch(/paused/)
})

it('treats unknown isolation and silo rules as advisory without relaxing risk limits', () => {
  const s = snapshot(true)
  s.isolation = 'unknown'
  s.others = [{ ...s.reserve, siloed: true, ceiling: 1n }]
  expect(planPool(s, borrow)).toMatchObject({ notice: expect.stringMatching(/simulation/), steps: [expect.anything()] })
  expect(planPool(s, { ...borrow, amount: 15000n }).steps).toEqual([])
})

it('shrinks a Max approval to available funds and rejects new principal inside the interest buffer', async () => {
  const s = snapshot(true)
  const input = { ...repay, amount: 4000n, full: true }
  const plan = planPool(s, input)
  const [task] = guardedSteps(plan, async () => planPool({ ...s, wallet: 4001n }, input, plan.approvalLimit))
  if (task?.kind !== 'task') throw Error()
  const steps = await task.run()
  expect(steps && steps[1]).toMatchObject({ amount: 4001n })
  s.scaledDebt = s.reserve.debt = 4001n
  expect(() => checkPlan(plan, planPool(s, input, plan.approvalLimit))).toThrow(/principal/)
})

it('keeps a fixed repayment ceiling while a third-party payment reduces the debt before signing', () => {
  const state = snapshot(true)
  const input = { ...repay, amount: 3000n }
  const preview = planPool(state, input)
  state.reserve.debt = state.scaledDebt = 2000n
  const capped = planPool(state, input)
  expect(capped.next?.debt).toBe(0n)
  expect(capped.steps).toMatchObject([{ amount: 3000n }, { maximumResult: 3000n }, { amount: 0n }])
  expect(() => checkPlan(preview, capped)).not.toThrow()
})
