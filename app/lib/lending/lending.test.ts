import { AccrualPosition } from '@morpho-org/blue-sdk'
import { decodeFunctionData, maxUint256, minInt256, zeroAddress, type Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { WAD, WARNING } from '../pool/math'
import { checkPlan } from '../tx/guarded'
import { checkOutcomes } from '../tx/outcomes'
import { subAccount } from '../vault/earnActions'
import { repaymentBudget, risk, type Input } from './common'
import { eulerHealth, eulerItems, evcAbi, evk, validateAccount } from './euler'
import { planFluid } from './fluid'
import { listaRestriction, planLista } from './lista'

const addr = (n: number) => ('0x' + String(n).repeat(40)) as Address
const user = addr(1), vault = addr(2), col = addr(3), evc = addr(4)
const loan = { address: addr(5), balance: 10n ** 9n, symbol: 'USDC', decimals: 6, spender: vault }
const collateral = { ...loan, address: addr(6), symbol: 'WETH' }
const input = (action: Input['action'], amount: bigint, full = false): Input => ({ action, amount, full })

describe('Moolah', () => {
  const position = new AccrualPosition({ user, collateral: 100000n, borrowShares: 0n, supplyShares: 0n }, {
    params: { loanToken: loan.address, collateralToken: collateral.address, oracle: addr(7), irm: addr(8), lltv: WAD * 8n / 10n },
    totalSupplyAssets: 1000000n, totalSupplyShares: 1000000000000n, totalBorrowAssets: 10000n, totalBorrowShares: 10000000000n,
    lastUpdate: 2n, fee: 0n, price: 10n ** 36n,
  })
  const state = { position, loan, collateral, provider: zeroAddress, allowed: true, blacklisted: false, minimum: 1000n }
  it('blocks broker, term, paused, whitelist, provider and restricted direct supply routes', () => {
    expect(listaRestriction(false, vault, false)).toMatch(/Broker/)
    expect(listaRestriction(false, zeroAddress, true)).toMatch(/Fixed-term/)
    expect(listaRestriction(true, zeroAddress, false)).toMatch(/paused/)
    expect(planLista({ ...state, allowed: false }, input('borrow', 1000n)).error).toMatch(/whitelist/)
    expect(planLista({ ...state, provider: vault }, input('supplyCollateral', 100n)).error).toMatch(/provider/)
    expect(planLista({ ...state, blacklisted: true }, input('supply', 1000n)).error).toMatch(/vault/)
  })
  it('enforces post-operation minLoan including debt rounded down and full repayment by shares', () => {
    for (const action of ['supply', 'borrow'] as const) {
      expect(planLista(state, input(action, 999n)).error).toMatch(/minLoan/)
      expect(planLista(state, input(action, 1000n)).error).toBeUndefined()
    }
    const p = position.borrow(3000n, 0n).position
    const repay = (amount: bigint, full = false) => planLista({ ...state, position: p }, input('repay', amount, full))
    expect(repay(2000n).debtAfter).toBe(1000n)
    expect(repay(2001n).error).toMatch(/minLoan/)
    expect(repay(3000n, true).steps).toMatchObject([{ amount: 3003n }, { call: { args: [expect.anything(), 0n, p.borrowShares, user, '0x'] } }, { amount: 0n }])
  })
  it('binds wallet, health and share outcomes', () => {
    const p = planLista(state, input('borrow', 80000n))
    expect(p).toMatchObject({ health: WAD, warning: true })
    expect(p.steps[0]).toMatchObject({ call: { address: vault, args: [expect.anything(), 80000n, 0n, user, user] } })
    expect(() => checkPlan(p, { ...p, health: WAD - 1n })).toThrow(/Health/)
    const supply = planLista(state, input('supply', 10000n))
    expect(() => checkPlan(supply, { ...supply, sharesReceived: 0n })).toThrow(/Share/)
  })
})

describe('EVC', () => {
  const account = subAccount(user, 7)
  const pair = { user, account, vault, col, evc, controller: false, enabled: false }
  const decoded = (action: Input['action'], full = false) => eulerItems({ ...pair, controller: action === 'repay' }, input(action, 100n, full), 88n)
    .map(({ targetContract, onBehalfOfAccount, data }) => {
      const { functionName, args } = decodeFunctionData({ abi: targetContract === evc ? evcAbi : evk, data })
      return [targetContract, onBehalfOfAccount, functionName, args]
    })
  it('keeps payments at the wallet and risk on the selected account, without operator grants', () => {
    expect(decoded('supplyCollateral')).toEqual([[col, user, 'deposit', [100n, account]], [evc, zeroAddress, 'enableCollateral', [account, col]]])
    expect(decoded('borrow')).toEqual([[evc, zeroAddress, 'enableController', [account, vault]], [vault, account, 'borrow', [100n, user]]])
    expect(decoded('repay')).toEqual([[vault, user, 'repay', [100n, account]]])
    expect(decoded('repay', true)).toEqual([[vault, user, 'repay', [maxUint256, account]], [vault, account, 'disableController', undefined]])
    expect(decoded('withdrawCollateral', true)).toEqual([[col, account, 'redeem', [88n, user, account]]])
    expect(decoded('withdrawCollateral')).toEqual([[col, account, 'withdraw', [100n, user, account]]])
  })
  it('requires a matching owner, prefix, unlocked mode and no operator path', () => {
    validateAccount(user, account, zeroAddress, false, [false])
    for (const args of [[vault, user, false, []], [account, vault, false, []], [account, user, true, []], [account, user, false, [true]]] as const) {
      expect(() => validateAccount(user, args[0], args[1], args[2], args[3])).toThrow()
    }
  })
  it('compares liquidation values and checks both thresholds independently of borrowing capacity', () => {
    const l = { queryFailure: false, liabilityLiquidation: 100n, collateralLiquidation: 105n, collateralBorrow: 99n } as Parameters<typeof eulerHealth>[1]
    const health = eulerHealth(1n, l)
    expect(health).toBe(WARNING)
    expect(() => checkOutcomes({ health }, { health: health - 1n })).toThrow(/Health/)
    expect(risk({ steps: [], health: WAD - 1n }).error).toBeDefined()
    expect(() => eulerHealth(1n, { ...l, queryFailure: true })).toThrow(/Lens/)
  })
})

describe('Fluid T1', () => {
  const state = { vault, nft: 89n, owner: user, user, debt: 50000n, deposited: 100000n, loan, collateral, principal: 1n,
    price: 10n ** 27n, operatePrice: 10n ** 27n, lt: 8000, maxLimit: 9000, factor: 7500, fee: 0,
    minimum: 12000n, withdrawable: 100000n, borrowable: 100000n }
  it('opens only by deposit, operates only owned NFTs and uses the wallet as recipient', () => {
    const open = { ...state, nft: 0n, deposited: 0n, debt: 0n }
    expect(planFluid(open, input('borrow', 20000n)).error).toMatch(/create/)
    expect(planFluid(open, input('supplyCollateral', 40000n)).steps[1]).toMatchObject({ call: { args: [0n, 40000n, 0n, user] } })
    expect(planFluid({ ...state, owner: col }, input('repay', 10000n)).error).toMatch(/owner/)
    expect(planFluid(state, input('repay', 10000n)).steps[1]).toMatchObject({ call: { args: [89n, 0n, -10000n, user] } })
    expect(planFluid(state, input('repay', 50000n, true)).steps).toMatchObject([{ amount: 50050n }, { call: { args: [89n, 0n, minInt256, user] } }, { amount: 0n }])
    expect(planFluid({ ...state, debt: 0n }, input('withdrawCollateral', 100000n, true)).steps[0]).toMatchObject({ call: { args: [89n, minInt256, 0n, user] } })
  })
  it('checks minimum debt, gap-adjusted cash, borrow limit, collateral factor and liquidation maximum', () => {
    expect(planFluid(state, input('repay', 38001n)).error).toMatch(/minimum/)
    expect(planFluid({ ...state, withdrawable: 19999n }, input('withdrawCollateral', 20000n)).error).toMatch(/gap/)
    expect(planFluid({ ...state, borrowable: 19999n }, input('borrow', 20000n)).error).toMatch(/borrow limit/)
    expect(planFluid(state, input('borrow', 25001n)).error).toMatch(/factor/)
    expect(planFluid(state, input('borrow', 40001n)).error).toMatch(/max limit/)
    const plan = planFluid(state, input('borrow', 20000n))
    expect(plan.health).toBe(8n * WAD / 7n)
    expect(() => checkPlan(plan, { ...plan, debtAfter: 70071n })).toThrow(/Debt/)
    expect(repaymentBudget(50002n, loan.balance, { steps: [], budget: 50050n })).toBe(50050n)
  })
})
