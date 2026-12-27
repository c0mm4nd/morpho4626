import { encodeAbiParameters, encodeEventTopics, parseAbi, zeroAddress, zeroHash, type Address, type PublicClient } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { fmt } from '../../format'
import { debtLimit } from '../../tx/outcomes'
import { oracleCost, roundingWarning } from '../cost'
import { activeOperators, revokeOperator } from './operators'
import { cv, dv, evc, minimumDebt, price, roundingReserve, type Request } from './route'
import { checkAdmission, checkSettlement } from './state'

const account = '0x1111111111111111111111111111111111111111'
const open: Request = { user: account, subId: 1, direction: 'open', seed: 1n, principal: minimumDebt, sell: 0n,
  repayCap: 0n, minutes: 10, limits: {} }
const reserves = [1000000000000n, 500n * 10n ** 18n, 0] as const

it('allows capped partial settlement while reserving debt-free collateral for a full release', () => {
  const retained = { debt: 0n, shares: 123n, controllers: [dv], collaterals: [cv] }
  checkSettlement(retained, 'partial')
  checkAdmission(retained, 'exit')
  for (const direction of ['open', 'partial'] as const) expect(() => checkAdmission(retained, direction)).toThrow(/Full exit/)
  for (const bad of [{ controllers: [] }, { collaterals: [dv] }, { shares: 0n }]) {
    expect(() => checkSettlement({ ...retained, ...bad }, 'partial')).toThrow()
  }
  const empty = { debt: 0n, shares: 0n, controllers: [], collaterals: [] }
  checkSettlement(empty, 'exit')
  for (const bad of [{ debt: 1n }, { shares: 1n }, { controllers: [dv] }, { collaterals: [cv] }]) {
    expect(() => checkSettlement({ ...empty, ...bad }, 'exit')).toThrow()
  }
})

it('rejects 23 net units from the 25-unit quote and compares exact inclusive rounding limits', () => {
  expect(() => oracleCost(25006655069782n, 22996351050000n)).toThrow(/oracle/)
  expect(oracleCost(100000n, 99000n)).toBe(100n)
  expect(oracleCost(100000n, 99001n)).toBe(100n)
  expect(() => oracleCost(100000n, 98999n)).toThrow()
  expect(roundingWarning(1001n, 1000n)).toBeUndefined()
  expect(roundingWarning(1000n, 999n)).toMatch(/0.1%/)
  expect(() => roundingWarning(100n, 99n)).toThrow(/too small/)
})

it('keeps both sides of arbitrary WAD limits distinct, even one tick away', () => {
  const limit = 1050000000000000000n
  expect(fmt.hf(1049999791676799731n, 5)).toBe('1.049999')
  expect(fmt.hf(limit + 1n, 5)).toBe('1.050000000000000001')
  expect(fmt.hf(limit, 5)).toBe('1.05000')
  expect(fmt.hf(limit + 4n, 5, limit + 4n)).toBe('1.050000000000000004')
  expect(fmt.ltv(849999999999999999n, undefined, 5, 850000000000000000n)).toBe('84.9999999999999999%')
})

it('reserves at least one unit of interest in addition to conversion rounding before opening', () => {
  expect(debtLimit(minimumDebt) - minimumDebt).toBe(roundingReserve + 1n)
  for (const principal of [2000n, minimumDebt - 1n]) {
    expect(() => price({ ...open, principal }, reserves, 0n)).toThrow(/0.005 USDC/)
  }
  price(open, reserves, 0n)
  const exit = { ...open, direction: 'exit', principal: 0n, seed: 0n } as const
  expect(() => price(exit, reserves, 2000n)).toThrow(/Repay Max/)
  expect(price(exit, reserves, minimumDebt).inputs.repayCap).toBeGreaterThan(minimumDebt)
  expect(price(exit, reserves, 0n).inputs.sell).toBe(0n)
})

describe('prefix operator scan', () => {
  const log = (operator: Address) => ({
    address: evc, blockNumber: '0x63', removed: false, blockHash: zeroHash, transactionHash: zeroHash, logIndex: '0x0',
    topics: encodeEventTopics({ abi: parseAbi(['event OperatorStatus(bytes19 indexed prefix,address indexed operator,uint256 flags)']),
      args: { prefix: account.slice(0, 40) as Address, operator } }),
    data: encodeAbiParameters([{ type: 'uint256' }], [1n]),
  })
  it('checks each candidate once on the selected account, including historical grants', async () => {
    const logs = [log(cv), { ...log(cv), logIndex: '0x1' }, { ...log(dv), logIndex: '0x2' }]
    const request = vi.fn().mockResolvedValueOnce(logs).mockResolvedValueOnce([]).mockResolvedValueOnce([{ logs }]).mockResolvedValue([])
    const readContract = vi.fn().mockResolvedValue(account)
    const multicall = vi.fn().mockResolvedValue([false, true])
    const client = { request, readContract, multicall } as unknown as PublicClient
    expect(await activeOperators(client, account, 100n)).toEqual([dv])
    expect(request.mock.calls.filter(([q]) => q.method === 'eth_getLogs').map(([q]) => [q.params[0].fromBlock, q.params[0].toBlock])).toEqual([['0x25', '0x64'], ['0x25', '0x62'], ['0x64', '0x64'], ['0x0', '0x24']])
    expect(multicall.mock.calls[0][0].contracts.map((c: { args: Address[] }) => c.args)).toEqual([[account, cv], [account, dv]])
    expect(revokeOperator(client, account, dv)).toMatchObject({ kind: 'call',
      call: { address: evc, functionName: 'setAccountOperator', args: [account, dv, false] } })
  })
  it.each([
    { topics: log(dv).topics }, { data: zeroHash }, { logIndex: '0x1' },
    { blockHash: '0x' + '11'.repeat(32) }, { transactionHash: '0x' + '22'.repeat(32) },
  ])('rejects equal counts with conflicting log identity %o', async patch => {
    const request = vi.fn().mockResolvedValueOnce([log(cv)]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ logs: [{ ...log(cv), ...patch }] }]).mockResolvedValue([])
    const multicall = vi.fn().mockResolvedValue([false])
    await expect(activeOperators({ request, multicall } as unknown as PublicClient, account, 100n)).rejects.toThrow(/Cannot confirm/)
    expect(multicall).not.toHaveBeenCalled()
  })
  it('bisects range errors and recovers silently omitted earlier grants', async () => {
    const logs = [{ ...log(cv), blockNumber: '0x53' }, log(dv)]
    const request = vi.fn(async ({ method, params: [q] }) => {
      if (method === 'eth_getBlockReceipts') return [{ logs: logs.filter(l => l.blockNumber === q) }]
      const start = BigInt(q.fromBlock), end = BigInt(q.toBlock)
      if (end - start >= 32n) throw Error('block range limit')
      return logs.filter(l => BigInt(l.blockNumber) >= start && BigInt(l.blockNumber) <= end).slice(-1)
    })
    const client = { request, readContract: async () => zeroAddress, multicall: async () => [true, false] }
    expect(await activeOperators(client as unknown as PublicClient, account, 100n)).toEqual([cv])
  })
  it('rejects pagination, unresolved caps and same-block truncation', async () => {
    for (const response of [{ next: 1 }, Array(1000).fill(log(cv)), [log(cv)]]) {
      const request = vi.fn(async ({ method, params: [q] }) => method === 'eth_getBlockReceipts'
        ? [{ logs: [log(cv), log(dv)] }] : response instanceof Array && response.length === 1 && q.toBlock !== '0x64' ? [] : response)
      await expect(activeOperators({ request } as unknown as PublicClient, account, 100n)).rejects.toThrow(/Cannot confirm/)
    }
  })
  it('fails closed on an RPC gap, corrupt logs or an incomplete state result', async () => {
    for (const result of [undefined, [{ ...log(cv), data: '0x' }], [log(cv)]]) {
      const client = { request: async () => result, readContract: async () => zeroAddress, multicall: async () => [] }
      await expect(activeOperators(client as unknown as PublicClient, account, 100n)).rejects.toThrow(/Cannot confirm/)
    }
  })
})
