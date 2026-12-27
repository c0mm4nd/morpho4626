import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, keccak256, maxUint256, parseAbi, parseAbiParameters, zeroHash, type PublicClient, type TransactionReceipt } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { RAY, reserveConfig, WAD } from '../../pool/math'
import { checkRefresh, checkRisk } from '../execution'
import { waitBatch } from '../../tx/atomic'
import { poolExecution } from './execute'
import { validateRequest } from './plan'
import { project } from './project'
import { adapter, bundler, directCalls, flashCalls, ga, markets, migration, router, usdc, weth, type PoolPlan,
  type PoolRequest, type Protocol } from './route'
import { validatePair, type PairState } from './state'

const user = '0x1111111111111111111111111111111111111111'
const open: PoolRequest = { protocol: 'aave', atomic: true, user, seed: 100000n, principal: 20000n,
  minutes: 10, direction: 'open', limits: {}, slippageBps: 50n, sell: 0n, repayCap: 0n }
const partial: PoolRequest = { ...open, direction: 'partial', seed: 0n, principal: 0n, sell: 20000n, repayCap: 18000n }
const quote = { minimum: 19998n, output: 20000n, slippageBps: 50n, deadline: BigInt(Math.floor(Date.now() / 1000)) + 600n }
function state(protocol: Protocol = 'aave'): PairState {
  const { pool, variable } = markets[protocol]
  function reserve(collateral: boolean): PairState['c'] {
    const token = collateral ? weth : usdc
    const scaledSupply = collateral ? 100000n : 0n, scaledDebt = collateral ? 0n : 40000n
    return {
      user, pool, asset: token, modern: protocol === 'aave', mode: 0, isolation: protocol === 'aave' ? 'removed' : 'legacy',
      supplyIndex: RAY, debtIndex: RAY, totalScaledSupply: 120000n, totalScaledDebt: 80000n, stableTotal: 0n,
      wallet: 100000n, liquidity: 120000n, scaledDebt, scaledSupply, others: [], allowance: 0n, health: 2n * WAD, available: 35000n,
      reserve: { ...reserveConfig((1n << 56n) | (1n << 58n)), token, price: 100n, unit: 100n, variable,
        variableRate: 1n, aToken: markets[protocol].aToken, stable: usdc, treasury: 0n, previousDebtIndex: RAY,
        supplyIndex: RAY, debtIndex: RAY, scaledDebt, scaledSupply,
        modeBorrowable: true, isolationDebt: 0n, collateral, supplied: scaledSupply, debt: scaledDebt, stableDebt: 0n,
        ltv: 7500n, threshold: 8000n },
    }
  }
  return { c: reserve(true), d: reserve(false), poolSnapshot: '0x01', currentGrants: [0n, 0n] }
}

function plan(protocol: Protocol = 'aave'): PoolPlan {
  const snapshot = state(protocol)
  const trade = { ...partial, protocol, inputs: partial, quote }
  return { ...trade, ...project(snapshot, trade, partial, quote), ...directCalls(trade, [0n, 0n]),
    chainId: 1, market: markets[protocol].pool, assets: [weth, usdc], block: 1n, budget: partial.repayCap, receiver: user,
    funded: true, atomicRequired: true, currentGrants: [0n, 0n], poolSnapshot: '0x01', scaledSupply: 100000n, scaledDebt: 40000n,
    rate: 1n, fees: { rate: 1n, borrow: 0n, flash: 0n, route: 10n } }
}

describe.each(['aave', 'spark'] as const)('%s single round', protocol => {
  it('self-borrows to the caller and clears each exact temporary allowance', () => {
    const inputs = { ...open, sell: open.principal }
    const { calls, permissions } = directCalls({ ...open, inputs, protocol, quote }, [23n, inputs.sell])
    const pool = markets[protocol].pool
    expect(permissions.map(p => [p.kind, p.spender, p.amount])).toEqual([
      ['allowance', pool, open.seed], ['allowance', router, inputs.sell], ['allowance', pool, quote.minimum],
    ])
    expect(calls.map(c => c.functionName)).toEqual(['approve', 'approve', 'supply', 'approve', 'borrow',
      'approve', 'approve', 'exactInput', 'approve', 'approve', 'supply', 'approve'])
    expect(calls.filter(c => c.functionName === 'approve').map(c => c.args![1])).toEqual([0n, open.seed, 0n, 0n, inputs.sell, 0n, quote.minimum, 0n])
    expect(calls[4].args).toEqual([usdc, open.principal, 2n, 0, user])
    expect(calls.every(c => !!encodeFunctionData(c))).toBe(true)
  })
  it.each([0n, 67067000n, 67067001n, 67067002n, maxUint256])('binds the MAX repayment despite prior allowance %s', current => {
    const inputs = { ...partial, sell: 67067001n, repayCap: 67067001n }
    const { calls } = directCalls({ ...partial, direction: 'exit', protocol, inputs,
      quote: { ...quote, minimum: 67067001n, output: 67067001n } }, [current, 0n])
    expect(calls.slice(-5).map(c => [c.functionName, c.args])).toEqual([
      ['approve', [markets[protocol].pool, 0n]], ['approve', [markets[protocol].pool, 67067001n]], ['repay', [usdc, maxUint256, 2n, user]],
      ['approve', [markets[protocol].pool, 0n]], ['withdraw', [weth, maxUint256, user]],
    ])
  })
  it('rejects invalid reserves, unsupported revisions and additional collateral or debt', () => {
    for (const patch of [{ siloed: true }, { ceiling: 1n }, { stableDebt: 1n }, { collateral: true }, { variable: weth }]) {
      const { c, d } = state(protocol)
      Object.assign(d.reserve, patch)
      expect(() => validatePair(c, d, protocol)).toThrow()
    }
    const { c, d } = state(protocol)
    validatePair(c, d, protocol)
    for (const patch of [{ mode: 1 }, { scaledDebt: 1n }, { others: [{ token: router }] }, { isolation: 'unknown' }]) {
      expect(() => validatePair(Object.assign({ ...c }, patch), d, protocol)).toThrow()
    }
  })
  it('checks caps across both supplies, borrowing power before resupply and liquidity', () => {
    const build = (s: PairState) => project(s, open, { ...open, sell: open.principal }, quote)
    expect(build(state(protocol)).worst.collateral).toBe(219998n)
    for (const patch of [{ frozen: true }, { paused: true }, { active: false }, { supplyCap: 230000n }]) {
      const s = state(protocol)
      Object.assign(s.c.reserve, patch)
      expect(() => build(s)).toThrow()
    }
    for (const patch of [{ borrowing: false }, { borrowCap: 90000n }, { frozen: true }, { paused: true }]) {
      const s = state(protocol)
      Object.assign(s.d.reserve, patch)
      expect(() => build(s)).toThrow()
    }
    const s = state(protocol)
    s.c.reserve.ltv = 2900n
    expect(() => build(s)).toThrow(/power/)
    s.d.liquidity = 1n
    expect(() => build(s)).toThrow(/liquidity/)
  })
  it('checks the initial withdrawal against the interest ceiling, even when the final HF passes', () => {
    const s = state(protocol)
    const inputs = { ...partial, sell: 50000n, repayCap: 38000n }
    const sale = { ...quote, minimum: 50000n, output: 50000n }
    expect(() => project(s, partial, inputs, sale)).toThrow(/Intermediate/)
    if (protocol === 'aave') expect(project(s, { ...partial, atomic: false }, inputs, sale).worst.debt).toBe(2040n)
    expect(() => project(s, partial, { ...partial, repayCap: 1n }, quote)).toThrow(/reduce LTV/)
    expect(() => project(s, partial, partial, { ...quote, minimum: 19799n })).toThrow(/oracle/)
  })
  it('locks principal, quote, receiver, fees, user limits, old interest and confirmation', () => {
    const p = plan(protocol)
    expect(p.worst.debt).toBe(22040n)
    checkRisk({ ...p, limits: { minHealthAfter: p.worst.health, maxLtvAfter: p.worst.ltv } })
    for (const limits of [{ minHealthAfter: p.worst.health + 1n }, { maxLtvAfter: p.worst.ltv - 1n }]) {
      expect(() => checkRisk({ ...p, limits })).toThrow(/risk limits/)
    }
    for (const key of ['rate', 'route', 'flash', 'borrow'] as const) {
      expect(() => checkRefresh(p, { ...p, fees: { ...p.fees, [key]: p.fees[key] + 1n } })).toThrow(/Fee/)
    }
    expect(() => checkRefresh(p, { ...p, poolSnapshot: '0x02' })).toThrow(/Position/)
    expect(() => checkRefresh(p, { ...p, before: { ...p.before, debt: 40041n } })).toThrow(/budget/)
    expect(() => checkRefresh(p, { ...p, receiver: ga })).toThrow()
    expect(() => checkRisk({ ...p, quote: { ...quote, minimum: 19997n } })).toThrow(/slippage/)
    const low = { ...p, worst: { ...p.worst, health: WAD } }
    const exec = { protocol: 'pool' as const, provider: vi.fn(), plan: low, verify: vi.fn(), rebuild: vi.fn() }
    expect(poolExecution(exec)).toEqual([])
    expect(poolExecution(exec, WAD)[0].kind).toBe('atomic')
  })
})

it('binds the Morpho callback, exact aToken pull, adapter sweeps and no delegation', () => {
  const { calls, permissions } = flashCalls({ ...partial, inputs: partial, quote })
  expect(permissions).toEqual([{ kind: 'allowance', token: markets.aave.aToken, spender: ga, amount: partial.sell }])
  expect(calls[0].address).toBe(bundler)
  const args = decodeFunctionData({ abi: parseAbi(['function multicall((address,bytes,uint256,bool,bytes32)[])']),
    data: encodeFunctionData(calls[0]) }).args[0]
  const [token, amount, data] = decodeFunctionData({ abi: parseAbi(['function morphoFlashLoan(address,uint256,bytes)']), data: args[0][1] }).args
  expect([token, amount, args[0][4]]).toEqual([usdc, partial.repayCap, keccak256(data)])
  const [inner] = decodeAbiParameters(parseAbiParameters('(address,bytes,uint256,bool,bytes32)[]'), data)
  expect(inner.map(row => row[0])).toEqual([ga, migration, ga, migration, adapter, adapter, adapter, migration, migration])
  expect([...inner, ...args].every(row => !row[2] && !row[3])).toBe(true)
  for (const row of [...inner.slice(5), args[1]]) {
    const [, receiver, amount] = decodeFunctionData({ abi: parseAbi(['function erc20Transfer(address,address,uint256)']), data: row[1] }).args
    expect([receiver, amount]).toEqual([user, maxUint256])
  }
  for (const r of [open, { ...partial, protocol: 'spark' as const }, { ...partial, direction: 'exit' as const }]) {
    expect(() => flashCalls({ ...r, inputs: partial, quote })).toThrow()
    expect(() => validateRequest({ ...r, atomic: false })).toThrow()
  }
})

it('reports a reverted atomic hash and refuses incomplete or non-atomic wallet statuses', async () => {
  const id = 'test'
  const status = { id, status: 200, atomic: true, chainId: '0x1', receipts: [{ transactionHash: zeroHash }] }
  const report = vi.fn()
  const run = (patch: object) => waitBatch({ request: async () => ({ ...status, ...patch }) }, { id }, report)
  await expect(run({ status: 500 })).rejects.toThrow(/failed/)
  expect(report).toHaveBeenCalledWith(zeroHash)
  for (const patch of [{ id: 'wrong' }, { receipts: [] }, { atomic: false }, { chainId: '0x38' }]) await expect(run(patch)).rejects.toThrow()
  await expect(run({})).resolves.toBe(zeroHash)
})

it('retains the requested cap, actual repayment and each extra sweep separately from aToken rounding', async () => {
  const { fillDetails, splitCollateral } = await import('./receipt')
  const p = { ...plan(), protocol: 'aave', atomicRequired: false, inputs: { ...partial, sell: 3n } } as const
  const collateral = splitCollateral(p, RAY * 2n, 10000000000001n)
  expect(collateral).toEqual({ returned: 1n, extraWeth: 10000000000000n })
  expect(fillDetails(40000000n, { paid: 38000004n, refund: 9156690n, extra: 9999n, ...collateral }))
    .toBe('Requested cap 40 USDC · Repaid 38.000004 USDC · Returned 9.15669 USDC and 0.000000000000000001 WETH · Extra sweep 0.009999 USDC · Extra sweep 0.00001 WETH')
  expect(splitCollateral({ ...plan(), direction: 'exit' }, RAY, 80003n)).toEqual({ returned: 80000n, extraWeth: 3n })
})

it('keeps verified EOA payment and remaining debt after an incomplete position read and never infers a fill', async () => {
  const { verifyPool } = await import('./receipt')
  const p = { ...plan(), protocol: 'aave', atomicRequired: false, inputs: { ...partial, repayCap: 15000000n } } as const
  const payment = { address: p.market, topics: encodeEventTopics({ abi: parseAbi([
    'event Repay(address indexed reserve,address indexed user,address indexed repayer,uint256 amount,bool useATokens)',
  ]), args: { reserve: usdc, user, repayer: migration } }),
  data: encodeAbiParameters(parseAbiParameters('uint256,bool'), [15000000n, false]) }
  const transfer = { address: usdc, topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer',
    args: { from: migration, to: markets.aave.cash } }), data: encodeAbiParameters(parseAbiParameters('uint256'), [15000000n]) }
  const readContract = vi.fn().mockResolvedValue(38000004n)
  const client = { readContract, multicall: async () => { throw Error('Incomplete position') } } as unknown as PublicClient
  const run = (logs: unknown[]) => verifyPool(client, p, { from: user, to: bundler, status: 'success', blockNumber: 123n, logs } as unknown as TransactionReceipt)
  await expect(run([payment, transfer])).rejects.toThrow(/Repaid 15 USDC · Remaining debt 38\.000004 USDC.*Do not repeat/)
  expect(readContract).toHaveBeenCalledWith(expect.objectContaining({ address: markets.aave.variable, blockNumber: 123n }))
  await expect(run([payment])).rejects.toThrow(/Repayment unverified/)
})
