import { describe, expect, it, vi } from 'vitest'
import { minInt256 } from 'viem'
import type { FluidState } from '../../lending/fluid'
import { advanceFluid, fullCost, unpackPosition } from '../../lending/fluidMath'
import { WARNING, WAD } from '../../pool/math'
import { debtLimit } from '../../tx/outcomes'
import { atomicExecution } from '../atomicExecution'
import { checkRefresh, checkRisk } from '../execution'
import { router, usdc } from '../pool/route'
import { validateRequest } from './plan'
import { project } from './project'
import { fluidCalls, path, vault, wsteth, market, type FluidPlan, type FluidRequest } from './route'

const user = '0x1111111111111111111111111111111111111111'
const nft = 20591n
const word = 8154980354904358319851950277127508650500n
const { collateral, gross, dust } = unpackPosition(word)
const state: FluidState = {
  nft, user, owner: user, vault, price: 1963058575318172322n, operatePrice: 1963058575318172322n,
  lt: 8800, maxLimit: 9250, factor: 8200, fee: 0, collateralMinimum: 10n ** 12n, loanMinimum: 1000n,
  minimum: 11890n, withdrawable: WAD, borrowable: 1000000000n, deposited: 199999999999999996n, debt: 42000001n,
  supplyIndex: 1006921043190n, borrowIndex: 1188913396460n, collateralRaw: collateral, debtRaw: gross - dust,
  loan: { ...market.loan, balance: 0n, spender: vault }, collateral: { ...market.collateral, balance: 0n, spender: vault },
}
const open: FluidRequest = { user, nft, minutes: 15, limits: {}, slippageBps: 30n, direction: 'open',
  seed: 0n, principal: 60000000n, sell: 0n, repayCap: 0n }
const deadline = BigInt(Math.floor(Date.now() / 1000)) + 600n
const quote = { output: 30451378114459482n, minimum: 30448332976648037n, slippageBps: 30n, deadline }
const inputs = { seed: 0n, principal: open.principal, sell: open.principal, repayCap: 0n }
const trade = { user, nft, direction: open.direction, inputs, quote } as const
const plan: FluidPlan = {
  ...trade, ...fluidCalls(trade), ...project(state, 'open', inputs, quote), block: 1n, chainId: 1,
  protocol: 'fluid', atomicRequired: true, funded: true, market: vault, assets: [wsteth, usdc], rawPosition: word,
  currentGrants: [0n, 0n], receiver: user, budget: 0n, limits: {}, rate: 625n, gap: 500, minimumBorrowing: state.minimum,
  feeBps: 0, fees: { rate: 0n, borrow: 0n, flash: 0n, route: 36000n },
}

describe('T1 #14', () => {
  it.each([{ nft: 0n }, { seed: 1n }, { sell: 1n }, { repayCap: 1n }, { slippageBps: 10000n },
    { principal: 0n }, { direction: 'partial' }, { direction: 'exit' } ] as const)('rejects invalid input %o', change => {
    expect(() => validateRequest({ ...open, ...change })).toThrow()
  })

  it('uses the compressed position for the second operation, including the quantum and dust', () => {
    const first = advanceFluid(state, 0n, -12000000n, 0)
    const slot = unpackPosition(2572222772607711653655960623950061432200n)
    expect(first.next).toMatchObject({ collateralRaw: slot.collateral, debtRaw: slot.gross - slot.dust })
    expect(advanceFluid(first.next, 100000000000000000n, 0n, 0)).toMatchObject({
      collateralAfter: 299999999999999994n, debtAfter: 30000008n,
    })
  })

  it('uses fixed wallet calls and exact allowances for both hops and the double Max exit', () => {
    const sell = 21500000000000000n
    const paid = fullCost(advanceFluid(state, -sell, 0n, 0).next)
    const repayCap = debtLimit(paid)
    expect(paid).toBeGreaterThan(fullCost(state))
    const exit = { ...trade, direction: 'exit' as const, inputs: { ...inputs, principal: 0n, sell, repayCap },
      quote: { ...quote, minimum: repayCap, output: repayCap } }
    const { calls } = fluidCalls(exit)
    expect(calls.map(c => c.args)).toEqual([
      [nft, -sell, 0n, user], [router, 0n], [router, sell], [[path(false), user, deadline, sell, repayCap]],
      [router, 0n], [vault, 0n], [vault, repayCap], [nft, minInt256, minInt256, user], [vault, 0n],
    ])
    expect(calls.map(c => c.address)).toEqual([vault, wsteth, wsteth, router, wsteth, usdc, usdc, vault, usdc])
    expect(project(state, 'exit', exit.inputs, exit.quote)).toMatchObject({ paid, worst: { debt: 0n, collateral: 0n, ltv: 0n } })
    expect(() => project(state, 'exit', { ...exit.inputs, repayCap: paid - 1n }, exit.quote)).toThrow(/budget/)
  })

  it('does not use the wallet, swap proceeds or the interest allowance to bypass a first-leg limit', () => {
    const build = (change: Partial<FluidState>) => project({ ...state, ...change }, 'open', inputs, quote)
    expect(() => build({ borrowable: inputs.principal - 1n })).toThrow(/borrow limit/)
    expect(() => build({ maxLimit: 2500 })).toThrow(/liquidation max/)
    expect(() => build({ operatePrice: state.operatePrice / 4n })).toThrow(/collateral factor/)
    expect(() => build({ loanMinimum: inputs.principal + 1n })).toThrow(/Liquidity/)
    expect(() => build({ collateralMinimum: quote.minimum + 1n })).toThrow(/Liquidity/)
    expect(() => build({ minimum: state.debt + inputs.principal + 1n })).toThrow(/minimum borrowing/)
  })

  it.each([
    [11889n, 10000n, '0.011889', '0.01'],
    [9999n, 1000n, '0.009999', '0.01'],
    [11890n, 15000n, '0.01189', '0.015'],
  ] as const)('shows both borrowing and operation limits for a debt-free NFT borrowing %s units', (principal, loanMinimum, amount, minimum) => {
    const empty = { ...state, debt: 0n, debtRaw: 0n, loanMinimum }
    expect(() => project(empty, 'open', { ...inputs, principal, sell: principal }, quote)).toThrow(
      new Error(`You entered ${amount} USDC. Fluid’s minimum borrowing amount is 0.01189 USDC and the minimum operation amount is ${minimum} USDC. Increase the borrow amount.`))
  })

  it('checks partial repayment, withdrawal gap and both Liquidity minimums independently', () => {
    const part = { ...inputs, sell: 8000000000000000n, repayCap: 15000000n, principal: 0n }
    const build = (change: Partial<FluidState>) => project({ ...state, ...change }, 'partial', part,
      { ...quote, minimum: 15742363n, output: 15743937n })
    expect(build({}).worst.ltv).toBeLessThan(plan.before.ltv)
    expect(() => build({ withdrawable: part.sell - 1n })).toThrow(/gap/)
    expect(() => build({ loanMinimum: part.repayCap + 1n })).toThrow(/Liquidity/)
    expect(() => build({ collateralMinimum: part.sell + 1n })).toThrow(/Liquidity/)
    expect(() => build({ minimum: state.debt - part.repayCap + 100n })).toThrow(/minimum borrowing.*Repay less or settle the full debt/)
  })

  it('locks NFT, old debt, route, output floor and fee components independently', () => {
    for (const change of [{ nft: nft + 1n }, { rawPosition: word + 1n }, { before: { ...plan.before, debt: debtLimit(state.debt) + 1n } },
      { quote: { ...quote, minimum: quote.minimum - 1n } }, { calls: plan.calls.slice(1) }]) {
      expect(() => checkRefresh(plan, { ...plan, ...change })).toThrow()
    }
    for (const key of ['rate', 'borrow', 'route'] as const) {
      expect(() => checkRefresh(plan, { ...plan, fees: { ...plan.fees, [key]: plan.fees[key] + 1n } })).toThrow(/Fee/)
    }
    expect(() => checkRisk({ ...plan, quote: { ...quote, minimum: quote.minimum - 1n } })).toThrow(/slippage/)
    expect(() => checkRisk({ ...plan, quote: { ...quote, slippageBps: 0n } })).toThrow(/slippage/)
  })

  it('requires low HF consent and never falls back to sequential calls or wallet upgrades', async () => {
    const request = vi.fn().mockResolvedValue({ '0x1': { atomic: { status: 'ready' } } })
    const execution = { plan: { ...plan, worst: { ...plan.worst, health: WARNING - 1n } },
      provider: async () => ({ request }), rebuild: vi.fn(), verify: vi.fn() }
    expect(atomicExecution(execution)).toEqual([])
    const [step] = atomicExecution(execution, WARNING - 1n)
    if (step?.kind !== 'atomic') throw Error()
    await expect(step.send(vi.fn(), vi.fn())).rejects.toThrow(/atomic wallet/)
    expect(request).toHaveBeenCalledOnce()
    expect(execution.rebuild).not.toHaveBeenCalled()
  })
})
