import { describe, expect, it, vi } from 'vitest'
import { decodeFunctionData, maxUint256 } from 'viem'
import { WAD, WARNING } from '../pool/math'
import { permissionRead, withPermission } from './permissions'
import { atomicRequest, atomicWallet, supportsAtomic } from './capabilities'
import { checkRefresh, checkRisk, guardedExecution, requireCleared } from './execution'
import { abi, cv, dv, eulerBatch, evc, pair, pairIn, pairOut, price, usdc, verifier, weth, type EulerPlan, type Request } from './euler/route'

const user = '0x1111111111111111111111111111111111111111'
const account = '0x1111111111111111111111111111111111111110'
const open: Request = { user, direction: 'open', seed: WAD, principal: 60000000n, sell: 0n, repayCap: 0n, subId: 1, limits: {}, minutes: 10 }
const partial: Request = { ...open, direction: 'partial', seed: 0n, principal: 0n, sell: WAD / 100n, repayCap: 15000000n }
const exit: Request = { ...partial, direction: 'exit', sell: 0n, repayCap: 0n }
const reserves = [2000000000000n, 1000n * WAD, 0] as const
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600)
const trade = price(partial, reserves, 60000000n)
const before = { collateral: WAD, debt: 60000000n, health: WARNING, ltv: WAD / 2n }
const base: EulerPlan = {
  protocol: 'euler', user, account, chainId: 1, market: dv, receiver: user, prefix: '0x11', block: 1n,
  assets: [weth, usdc], shares: WAD, exact: before.debt << 31n, index: 10n ** 27n,
  direction: 'partial', inputs: trade.inputs, permissions: [], currentGrants: [], fees: { flash: 0n, borrow: 0n, rate: 0n, route: 30n },
  quote: { output: trade.output, minimum: trade.output, slippageBps: 0n, deadline }, simulated: true, funded: true, before, limits: {},
  worst: { ...before, health: 2n * WAD, debt: trade.debtMax }, budget: trade.budget, debtMax: trade.debtMax,
  refund: 1n, collateralOut: 0n, impactBps: 10n, netInput: 1n, netOutput: 1n, liquidation: WAD, warnings: [], legs: [{ sharesReceived: 10000n }, { sharesSpent: 10000n }],
  calls: [{ address: evc, abi, functionName: 'batch', args: [eulerBatch(partial, trade, deadline)] }],
}

describe('atomic wallet eligibility', () => {
  const supported = { atomic: { status: 'supported' } }
  it('queries the connected account and exact chain, denies upgrades and unknowns', async () => {
    const request = vi.fn().mockResolvedValueOnce({ '0x1': supported }).mockRejectedValueOnce(Error('unsupported'))
    expect(await atomicWallet({ request }, user, 1)).toBe(true)
    expect(request).toHaveBeenCalledWith({ method: 'wallet_getCapabilities', params: [user, ['0x1']] })
    expect(await atomicWallet({ request }, user, 1)).toBe(false)
    for (const value of [null, {}, { '0x38': supported }, { '0x1': { atomicBatch: { supported: true } } },
      { '0x1': { atomic: { status: 'ready' } } }, { '0x0': supported, '0x1': { atomic: { status: 'unsupported' } } }]) {
      expect(supportsAtomic(value, 1)).toBe(false)
    }
    expect(supportsAtomic({ '0x0': supported }, 1)).toBe(true)
  })
})

describe('one confirmation', () => {
  it('keeps independent integer floors, inputs, fees, account, receiver, exact principal and calldata', () => {
    checkRefresh(base, { ...base, legs: [{ sharesReceived: 9999n }, { sharesSpent: 10001n }] })
    for (const change of [
      { legs: [{ sharesReceived: 9998n }, { sharesSpent: 1n }] }, { legs: [{ sharesReceived: 10002n }, { sharesSpent: 10002n }] },
      { inputs: { ...base.inputs, sell: base.inputs.sell + 1n } }, { receiver: account }, { account: user }, { chainId: 56 },
      { exact: base.exact + (1n << 31n) }, { exact: base.exact - 1n }, { shares: base.shares + 1n },
      { fees: { ...base.fees, route: 31n } }, { fees: { ...base.fees, flash: 1n } }, { calls: [] },
      { quote: { ...base.quote, minimum: base.quote.minimum - 1n } },
    ] satisfies Partial<EulerPlan>[]) expect(() => checkRefresh(base, { ...base, ...change })).toThrow()
    checkRefresh(base, { ...base, exact: base.exact * 10001n / 10000n, index: base.index * 10001n / 10000n })
  })
  it('requires hard settlement, user limits and explicit low health consent', () => {
    expect(() => checkRisk({ ...base, direction: 'exit', worst: { ...before, debt: 0n, collateral: 0n } })).toThrow(/settlement/)
    expect(() => checkRisk({ ...base, worst: { ...before, health: WAD - 1n } })).toThrow()
    for (const limits of [{ minHealthAfter: before.health + 1n }, { maxLtvAfter: before.ltv - 1n }]) {
      expect(() => checkRisk({ ...base, worst: before, limits })).toThrow(/risk limits/)
    }
    const plan = { ...base, worst: { ...before, health: WARNING - 1n } }
    const args = { plan, rebuild: async () => plan, verify: async () => '' }
    expect(guardedExecution(args)).toEqual([])
    expect(guardedExecution(args, plan.worst.health)).toHaveLength(1)
    expect(() => checkRefresh({ ...base, worst: before }, plan)).toThrow(/threshold/)
  })
  it('rejects residuals, delegations and operator grants', () => {
    requireCleared([0n], [0n], [false])
    expect(() => requireCleared([1n], [], [])).toThrow()
    expect(() => requireCleared([], [0n, 1n], [])).toThrow()
    expect(() => requireCleared([], [], [true])).toThrow()
  })
  it('never rebases after a grant, even if consecutive losses are each only one bp', async () => {
    const plan: EulerPlan = { ...base, currentGrants: [0n], permissions: [{ kind: 'allowance', token: weth, spender: cv, amount: WAD }] }
    const rebuild = vi.fn().mockResolvedValueOnce(plan)
      .mockResolvedValueOnce({ ...plan, legs: [{ sharesReceived: 9999n }, plan.legs[1]] })
      .mockResolvedValueOnce({ ...plan, legs: [{ sharesReceived: 9998n }, plan.legs[1]] })
    const [initial] = guardedExecution({ plan, rebuild, verify: async () => '' })
    if (initial.kind !== 'task') throw Error()
    const [approve, submit] = (await initial.run())!
    if (approve.kind !== 'approve' || submit.kind !== 'call') throw Error()
    await approve.beforeSign!()
    await expect(submit.beforeSign!()).rejects.toThrow(/Share amount/)
    expect(rebuild.mock.calls.every(([p]) => p === plan)).toBe(true)
  })
})

describe('direct Euler pair', () => {
  it.each([open, partial, exit])('binds all targets, amounts and redemption recipients for $direction', req => {
    const isOpen = req === open
    const t = price(req, reserves, isOpen ? 0n : before.debt)
    const items = eulerBatch(req, t, deadline)
    const decoded = items.map(i => decodeFunctionData({ abi, data: i.data }))
    expect(items.every(i => !i.value && [cv, dv, evc, pair, verifier].includes(i.targetContract))).toBe(true)
    expect(decoded.find(d => d.functionName === 'swap')?.args).toEqual(isOpen ? [0n, t.output, verifier, '0x'] : [t.output, 0n, dv, '0x'])
    expect(decoded.find(d => d.functionName === 'verifyDebtMax')?.args).toEqual([dv, account, t.debtMax, deadline])
    for (const d of decoded.filter(d => d.functionName === 'redeem')) expect(d.args).toEqual([maxUint256, user, account])
    if (isOpen) expect(decoded[2].args).toEqual([open.principal, pair])
    else expect(decoded[0].args).toEqual([t.inputs.sell, pair, account])
    if (req === exit) {
      expect(t.debtMax).toBe(0n)
      expect(t.inputs.repayCap + 4n).toBe(t.budget)
      expect(decoded.slice(-4).map(d => d.functionName)).toEqual(['verifyDebtMax', 'disableController', 'redeem', 'disableCollateral'])
      expect(pairOut(t.inputs.sell - 1n, reserves[1], reserves[0])).toBeLessThan(t.budget)
      expect(pairOut(t.inputs.sell, reserves[1], reserves[0])).toBeGreaterThanOrEqual(t.budget)
    }
  })
  it('fails closed on unavailable liquidity, price impact, insufficient coverage and invalid accounts', () => {
    expect(() => pairIn(10n, 10n, 10n)).toThrow()
    expect(() => price(open, [0n, WAD, 0], 0n)).toThrow()
    expect(() => price({ ...open, principal: reserves[0] }, reserves, 0n)).toThrow()
    expect(() => price({ ...partial, repayCap: trade.output - 3n }, reserves, before.debt)).toThrow()
    expect(() => price(exit, reserves, 999n)).toThrow()
    expect(() => eulerBatch({ ...partial, subId: 0 }, trade, deadline)).toThrow()
    expect(() => eulerBatch({ ...partial, subId: 256 }, trade, deadline)).toThrow()
    expect(() => price(partial, [reserves[0] / 2n, reserves[1], 0], before.debt, base)).toThrow()
  })
})

it('rejects an allowance race, missing funded simulation and an expired deadline', async () => {
  const plan: EulerPlan = { ...base, currentGrants: [1n], permissions: [{ kind: 'allowance', token: weth, spender: cv, amount: WAD }] }
  const verify = async () => ''
  const [initial] = guardedExecution({ plan, rebuild: async () => ({ ...plan, funded: false }), verify })
  if (initial.kind !== 'task') throw Error()
  const [approve, batch] = (await initial.run())!
  if (approve.kind !== 'approve' || batch.kind !== 'call') throw Error()
  await expect(approve.beforeSign!(0n)).rejects.toThrow(/Allowance changed/)
  await expect(batch.beforeSign!()).rejects.toThrow(/full simulation/)
  const expired = { ...base, quote: { ...base.quote, deadline: 1n } }
  const [late] = guardedExecution({ plan: expired, rebuild: async () => expired, verify })
  if (late.kind !== 'task') throw Error()
  await expect(late.run()).rejects.toThrow(/expired/)
})

it('encodes one indivisible wallet request and scopes exact permissions to the consuming call', async () => {
  const grant = { token: usdc, spender: dv, amount: 5n, kind: 'delegation' } as const
  expect(permissionRead(user, grant).functionName).toBe('borrowAllowance')
  const calls = withPermission(grant, 6n, base.calls[0])
  expect(calls.map(c => c.functionName)).toEqual(['approveDelegation', 'approveDelegation', 'batch', 'approveDelegation'])
  expect(calls[0].args).toEqual([dv, 0n])
  expect(calls[1].args).toEqual([dv, 5n])
  expect(calls[3].args).toEqual([dv, 0n])
  expect(withPermission({ ...grant, kind: 'allowance' }, 5n, base.calls[0]).map(c => c.functionName)).toEqual(['approve', 'approve', 'batch', 'approve'])
  const pool = { ...base, protocol: 'aave', poolSnapshot: '0x', calls, atomicRequired: true } as const
  const request = vi.fn().mockResolvedValueOnce({ '0x1': { atomic: { status: 'ready' } } })
    .mockResolvedValueOnce({ '0x1': { atomic: { status: 'supported' } } })
  await expect(atomicRequest({ request }, pool)).rejects.toThrow(/atomic wallet/)
  const batch = await atomicRequest({ request }, pool)
  expect(batch.method).toBe('wallet_sendCalls')
  expect(batch.params[0].atomicRequired).toBe(true)
  expect(batch.params[0].calls).toHaveLength(4)
  expect(request.mock.calls.every(([r]) => r.method === 'wallet_getCapabilities')).toBe(true)
})

it('does not spend another bp or loosen zero slippage on a refresh', () => {
  const quote = { ...base.quote, output: 10000n, minimum: 9999n }
  expect(() => checkRisk({ ...base, quote })).toThrow(/slippage/)
  checkRisk({ ...base, quote: { ...quote, slippageBps: 50n } })
  expect(() => checkRisk({ ...base, quote: { ...quote, minimum: 9998n, slippageBps: 50n } })).toThrow(/slippage/)
})
