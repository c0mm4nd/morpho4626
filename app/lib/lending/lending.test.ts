import { AccrualPosition } from '@morpho-org/blue-sdk'
import { decodeFunctionData, maxUint256, minInt256, zeroAddress, type Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { WAD, WARNING } from '../pool/math'
import { checkPlan, guardedSteps } from '../tx/guarded'
import { checkOutcomes } from '../tx/outcomes'
import { subAccount } from '../vault/earnActions'
import { repaymentBudget, risk, type Input } from './common'
import { eulerHealth, eulerItems, evcAbi, evk, validateAccount } from './euler'
import { planFluid } from './fluid'
import { liquidityMinimum } from './fluidLiquidity'
import { fullCost, projectFluid, unpackPosition } from './fluidMath'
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
    expect(p).toMatchObject({ health: WAD, warning: true, borrow: { existing: 0n, principal: 80000n, fees: 0n } })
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
  const state = { vault, nft: 89n, owner: user, user, debt: 50000n, deposited: 100000n, loan, collateral,
    collateralRaw: 100000n, debtRaw: 50001n, supplyIndex: 10n ** 12n, borrowIndex: 10n ** 12n,
    price: 10n ** 27n, operatePrice: 10n ** 27n, lt: 8000, maxLimit: 9000, factor: 7500, fee: 0,
    collateralMinimum: 1000n, loanMinimum: 10000n, minimum: 12000n, withdrawable: 100000n, borrowable: 100000n }
  it('opens only by deposit, operates only owned NFTs and uses the wallet as recipient', () => {
    const open = { ...state, nft: 0n, deposited: 0n, debt: 0n, collateralRaw: 0n, debtRaw: 0n }
    expect(planFluid(open, input('borrow', 20000n)).error).toMatch(/create/)
    expect(planFluid(open, input('supplyCollateral', 40000n)).steps[1]).toMatchObject({ call: { args: [0n, 40000n, 0n, user] } })
    expect(planFluid({ ...state, owner: col }, input('repay', 10000n)).error).toMatch(/owner/)
    expect(planFluid(state, input('repay', 10000n)).steps[1]).toMatchObject({ call: { args: [89n, 0n, -10000n, user] } })
    expect(planFluid(state, input('repay', 50000n, true)).steps).toMatchObject([{ amount: 50052n }, { call: { args: [89n, 0n, minInt256, user] } }, { amount: 0n }])
    expect(planFluid({ ...state, debt: 0n, debtRaw: 0n }, input('withdrawCollateral', 100000n, true)).steps[0]).toMatchObject({ call: { args: [89n, minInt256, 0n, user] } })
  })
  it('checks minimum debt, gap-adjusted cash, borrow limit, collateral factor and liquidation maximum', () => {
    expect(planFluid(state, input('repay', 38001n)).error).toMatch(/minimum/)
    expect(planFluid({ ...state, withdrawable: 19999n }, input('withdrawCollateral', 20000n)).error).toMatch(/gap/)
    expect(planFluid({ ...state, borrowable: 19999n }, input('borrow', 20000n)).error).toMatch(/borrow limit/)
    expect(planFluid(state, input('borrow', 25001n)).error).toMatch(/factor/)
    expect(planFluid(state, input('borrow', 40001n)).error).toMatch(/max limit/)
    const plan = planFluid(state, input('borrow', 20000n))
    expect(plan.health).toBe(80000n * WAD / 70003n)
    expect(() => checkPlan(plan, { ...plan, debtAfter: 70074n })).toThrow(/Debt/)
    expect(repaymentBudget(50002n, loan.balance, { steps: [], budget: 50050n })).toBe(50050n)
  })

  // Ethereum block 26717329, timestamp 1798322312. Observed via positionByNftId
  // after deposit + borrow, and operate(minInt256) eth_call on that NFT.
  const indices = { supplyIndex: 1006921043190n, borrowIndex: 1188913396460n }
  const micro = { ...state, ...indices, deposited: 7999999999999n, debt: 0n, debtRaw: 0n,
    collateralRaw: unpackPosition(71562308212014124986699612161n).collateral,
    price: 1963058575318172322n, operatePrice: 1963058575318172322n, lt: 8800, factor: 8200, minimum: 11890n }

  it('checks the #55 underlying token threshold before creating approval steps', () => {
    const min = liquidityMinimum(18n << 44n, 18)
    const wstETH = { ...collateral, decimals: 18, symbol: 'wstETH', balance: 10n ** 18n }
    const open = { ...micro, nft: 0n, deposited: 0n, collateralRaw: 0n, collateral: wstETH, collateralMinimum: min }
    for (const amount of [100000n, 999999999999n]) {
      expect(planFluid(open, input('supplyCollateral', amount))).toMatchObject({
        steps: [], error: expect.stringMatching(/Liquidity minimum of 0.000001 wstETH/),
      })
    }
    expect(planFluid(open, input('supplyCollateral', 1000000000000n)).steps).toHaveLength(2)
    expect(liquidityMinimum(8n << 44n, 8)).toBe(1000n)
    expect(liquidityMinimum((6n << 44n) | (4n << 49n), 6)).toBe(10000n)
    const loanMinimum = liquidityMinimum((18n << 44n) | (16n << 49n), 18)
    expect(loanMinimum).toBe(10n ** 16n)
    for (const action of ['repay', 'borrow'] as const) {
      expect(planFluid({ ...state, loanMinimum }, input(action, 20000n)).error).toMatch(/Liquidity minimum/)
    }
    expect(planFluid({ ...state, loanMinimum }, input('repay', 50000n, true)).steps).toEqual([])
    expect(planFluid({ ...state, collateralMinimum: min }, input('withdrawCollateral', 10000n)).error).toMatch(/Liquidity minimum/)
  })

  it.each([
    [447264426325102980986425057476609n, 42000017n, 42000018n, 42004218n],
    [545977082916385479536119908401153n, 1000000000017n, 1000000001018n, 1000100001018n],
  ])('blocks a 0 to 1 bp fee change after simulation for T1 #14 (%s)', async (word, amount, before, after) => {
    const quote = (fee: number) => planFluid({ ...micro, ...fromStorage(word), fee, borrowable: amount }, input('borrow', amount))
    const plan = quote(0)
    expect(plan).toMatchObject({ debtAfter: before, borrow: { existing: 0n, principal: amount, fees: 0n } })
    let fee = 0
    const [task] = guardedSteps(plan, async () => quote(fee))
    if (task?.kind !== 'task') throw Error()
    const calls = await task.run()
    const call = calls && calls[0]
    if (!call || call.kind !== 'call') throw Error()
    fee = 1
    expect(quote(fee).debtAfter).toBe(after)
    await expect(call.beforeSign!()).rejects.toThrow(/fee increased/)
    expect(() => checkPlan(quote(1), plan)).not.toThrow()
  })

  it('allows index accrual at 17 bps even when re-ticking changes rounding by one unit', () => {
    const raw = fromStorage(121994208006254968123465296127350642109897148n)
    const quote = (debt: bigint, supplyIndex: bigint, borrowIndex: bigint) =>
      planFluid({ ...micro, ...raw, borrowable: 42000017n, debt, supplyIndex, borrowIndex, fee: 17 }, input('borrow', 42000017n))
    const before = quote(1001700001019n, 1006921043190n, 1188913396461n)
    const after = quote(1001700049884n, 1006921043451n, 1188913454459n)
    expect(before).toMatchObject({ debtAfter: 1001742073440n, borrow: { fees: 71401n, rounding: 1003n } })
    expect(after).toMatchObject({ debtAfter: 1001742122306n, borrow: { fees: 71401n, rounding: 1004n } })
    expect(() => checkPlan(before, after)).not.toThrow()
  })

  function fromStorage(word: bigint) {
    const { collateral, gross, dust } = unpackPosition(word)
    return { ...indices, collateralRaw: collateral, debtRaw: gross - dust }
  }

  it.each([
    [8000000000000n, 12000n, 7999999999999n, 12002n, 12004n, 166153571035422696127100869236807048n],
    [10000000000000n, 11891n, 9999999999999n, 11892n, 11894n, 166153588925999749126128516284340212n],
    [56000000000000n, 74123n, 55999999999999n, 74125n, 74127n, 9803056969849912046773459175721719508n],
    [200000000000000000n, 42000000n, 199999999999999996n, 42000001n, 42000003n, 8154980354904358319851950277127508650500n],
    [1234567890123456789n, 1000000000n, 1234567890123456784n, 1000000001n, 1000000003n, 62936121336036160595428268345693181107188n],
    [9000000000000000000n, 8943112988n, 8999999999999999977n, 8943112998n, 8943113000n, 1771108077504145776372934994922526998583760n],
  ])('matches T1 #14 for %s collateral and %s borrowed', (supply, borrow, collateralAfter, debtAfter, cost, word) => {
    const empty = { ...indices, collateralRaw: 0n, debtRaw: 0n }
    expect(projectFluid(empty, supply, 0n, 0).collateralAfter).toBe(collateralAfter)
    const position = fromStorage(word)
    expect(projectFluid({ ...position, debtRaw: 0n }, 0n, borrow, 0)).toEqual({ collateralAfter, debtAfter })
    expect(fullCost(position)).toBe(cost)
  })

  it.each([
    [8154980354904358319851950277127508650500n, 0n, -12000000n, 199999999999999996n, 30000006n],
    [2572222772607711653655960623950061432200n, 100000000000000000n, 0n, 299999999999999994n, 30000008n],
    [5797262085564757209013077310125541224896n, -100000000000000000n, 0n, 199999999999999992n, 30000011n],
    [2571558158609819195719499713220666518920n, 0n, 20000000n, 199999999999999992n, 50000014n],
  ])('re-applies tick rounding to existing position %s', (word, col, debt, collateralAfter, debtAfter) => {
    expect(projectFluid(fromStorage(word), col, debt, 0)).toEqual({ collateralAfter, debtAfter })
  })

  it('matches the settled micro-loan HF and keeps received assets separate from debt', () => {
    expect(planFluid(micro, input('borrow', 11889n)).error).toMatch(/minimum/)
    const quote = planFluid(micro, input('borrow', 12000n))
    const actual = 1151469119333294922n
    expect(quote).toMatchObject({ assetsReceived: 12000n, debtAfter: 12002n, health: actual })
    expect(() => checkOutcomes(quote, { ...quote, health: actual })).not.toThrow()
    expect(() => checkOutcomes({ health: 1151661030853183804n }, { health: actual })).toThrow(/1 bp/)
  })

  it('rounds the raw fee conservatively and accounts for the collateral exponent on repayment', () => {
    // 20001 raw plus 21 fee units (20 on older vaults) and one update unit.
    expect(projectFluid({ ...state, debtRaw: 0n }, 0n, 20000n, 10).debtAfter).toBe(20023n)
    // At tick zero the ratio is exactly one. With a 56-bit coefficient the
    // next representable collateral value above 2^60 is 32 units away.
    const word = (((1n << 55n) << 8n | 5n) << 45n) | 2n
    expect(unpackPosition(word)).toMatchObject({ tick: 0n, collateral: 1n << 60n, gross: (1n << 60n) + 33n })
  })

  const position = unpackPosition(166153571035422696127100869236807048n)
  const borrowed = { ...micro, debt: 12002n, debtRaw: position.gross - position.dust }
  const repayAll = (balance: bigint) => planFluid({ ...borrowed, loan: { ...loan, balance } }, input('repay', 12002n, true))

  it('checks the exact full payment before allowing any approval and floors the 10 bps buffer', async () => {
    expect(position).toMatchObject({ collateral: micro.collateralRaw, tick: -13666n, dust: 1n })
    expect(fullCost(borrowed)).toBe(12004n)
    for (const n of [12002n, 12003n]) {
      expect(repayAll(n)).toMatchObject({ steps: [], error: expect.stringMatching(/0.012004 USDC/) })
    }
    for (const [balance, budget] of [[12004n, 12004n], [12008n, 12008n], [99999n, 12016n]] as const) {
      expect(repayAll(balance)).toMatchObject({ repayAll: 12004n, budget, debtAfter: 0n,
        steps: [{ amount: budget }, { call: { args: [89n, 0n, minInt256, user] } }, { amount: 0n }] })
    }
    const plan = repayAll(99999n)
    let wallet = 12002n
    const [task] = guardedSteps(plan, async () => repayAll(wallet))
    if (task?.kind !== 'task') throw Error()
    await expect(task.run()).rejects.toThrow(/Insufficient wallet/)
    wallet = 99999n
    const steps = await task.run()
    const approve = steps && steps[0]
    if (!approve || approve.kind !== 'approve') throw Error()
    wallet = 12004n
    await expect(approve.beforeSign!()).rejects.toThrow(/budget/)
    const reduced = await task.run()
    const capped = reduced && reduced[0]
    if (!capped || capped.kind !== 'approve') throw Error()
    wallet = 12002n
    await expect(capped.beforeSign!()).rejects.toThrow(/Insufficient wallet/)
  })
})
