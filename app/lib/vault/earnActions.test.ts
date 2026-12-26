import { decodeFunctionData, erc4626Abi, type Address, type PublicClient } from 'viem'
import { describe, expect, it } from 'vitest'
import { checkPlan } from '@/lib/tx/guarded'
import { planEarn, readEarn, subAccount, type EarnState } from './earnActions'

const user: Address = '0x1111111111111111111111111111111111111111'
const evc: Address = '0x2222222222222222222222222222222222222222'
const vault: Address = '0x3333333333333333333333333333333333333333'
const asset: Address = '0x4444444444444444444444444444444444444444'
const deposit = { action: 'deposit', amount: 100n, isMax: false } as const
const exit = { action: 'withdraw', amount: 100n, isMax: true } as const

function snapshot(kind: string): EarnState {
  const euler = kind.startsWith('Euler')
  const subId = euler ? 1 : 0
  return {
    user, vault, asset, decimals: 6, kind, subId, owner: subAccount(user, subId), evc: euler ? evc : undefined,
    allowance: 0n, assetBalance: 100n, shares: 91n, maxDeposit: 100n, maxWithdraw: 100n, maxRedeem: 91n, userAssets: 100n,
    minimum: 0n, controlled: false, rounded: false, blockNumber: 1n, queue: kind === 'Lista vault' || kind === 'Euler Earn' ? 2n : undefined,
  }
}

describe.each(['Fluid fToken', 'Euler EVK', 'Euler Earn', 'Spark Savings', 'Lista vault'])('%s', kind => {
  const s = snapshot(kind)
  it('checks the wallet and deposit cap before an exact approval', () => {
    expect(planEarn(s, deposit).steps[0]).toEqual(expect.objectContaining({ token: asset, spender: vault, amount: 100n }))
    expect(planEarn({ ...s, maxDeposit: 99n }, deposit).steps).toEqual([])
    expect(planEarn({ ...s, assetBalance: 99n }, deposit).steps).toEqual([])
  })
  it('redeems every share to the wallet, including nested EVC calls', () => {
    const [step] = planEarn(s, exit).steps
    if (step?.kind !== 'call') throw Error('Missing redemption')
    if (s.evc) {
      expect(step.call.address).toBe(evc)
      const [item] = step.call.args![0] as { data: Address; onBehalfOfAccount: Address }[]
      expect(item!.onBehalfOfAccount).toBe(s.owner)
      expect(decodeFunctionData({ abi: erc4626Abi, data: item!.data })).toMatchObject({ functionName: 'redeem', args: [91n, user, s.owner] })
    } else expect(step.call).toMatchObject({ functionName: 'redeem', args: [91n, user, user] })
    expect(planEarn({ ...s, maxWithdraw: 99n }, exit).steps).toEqual([])
    expect(planEarn({ ...s, maxRedeem: 90n }, exit).steps).toEqual([])
    expect(planEarn({ ...s, maxRedeem: 0n }, { ...exit, isMax: false, amount: 1n }).error).toMatch(/synchronous/)
    expect(() => checkPlan(planEarn(s, exit), planEarn({ ...s, shares: 90n }, exit))).toThrow(/changed/)
  })
})

it.each(['Lista vault', 'Euler Earn'])('checks %s queue liquidity and double-floor rounding', kind => {
  const s = snapshot(kind)
  expect(planEarn({ ...s, queue: 0n }, exit).error).toMatch(/queue/)
  expect(planEarn({ ...s, maxRedeem: 90n, rounded: true }, exit).steps).toHaveLength(1)
  expect(planEarn({ ...s, maxRedeem: 0n, rounded: true }, exit).steps).toEqual([])
})

it('preserves the EVC prefix and blocks controller restrictions', () => {
  expect(subAccount(user, 0)).toBe(user)
  expect(subAccount(user, 1)).toBe(user.slice(0, -1) + '0')
  expect(() => subAccount(user, 256)).toThrow()
  expect(planEarn({ ...snapshot('Euler EVK'), controlled: true, maxRedeem: 0n }, exit).error).toMatch(/controller/)
})

it('rejects insignificant Fluid deposits and never silently changes a full exit to a partial withdrawal', () => {
  const s = snapshot('Fluid fToken')
  expect(planEarn({ ...s, minimum: 101n }, deposit).error).toMatch(/minimum/)
  expect(planEarn({ ...s, userAssets: 101n, maxWithdraw: 101n }, exit).steps).toEqual([])
})

it.each(['Bridged sUSDS', 'Unknown'])('rejects %s before querying a token or building an approval', async kind => {
  await expect(readEarn({} as PublicClient, snapshot(kind))).rejects.toThrow(/Unsupported/)
})

it('rejects a native asset placeholder and a stale RPC head', async () => {
  const s = snapshot('Fluid fToken')
  await expect(readEarn({} as PublicClient, { ...s, asset: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' })).rejects.toThrow(/Native/)
  const stale = { getBlock: async () => ({ timestamp: 1n, number: 2n }) } as unknown as PublicClient
  await expect(readEarn(stale, s)).rejects.toThrow(/stale/)
})

it('rejects a disabled EVC prefix, a different owner and a paused Lista deployment', async () => {
  function client(owner: Address, lockdown: boolean) {
    return {
      getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)), number: 31n }),
      multicall: async ({ contracts }: { contracts: unknown[] }) => contracts.length === 3
        ? [owner, lockdown, []] : [asset, 6, 100n, 0n, 200n, 0n, 0n, 0n],
      readContract: async ({ functionName }: { functionName: string }) => functionName === 'paused' ? true : evc,
    } as unknown as PublicClient
  }
  await expect(readEarn(client(user, true), snapshot('Euler EVK'))).rejects.toThrow(/lockdown/)
  await expect(readEarn(client(asset, false), snapshot('Euler Earn'))).rejects.toThrow(/another wallet/)
  await expect(readEarn(client(user, false), snapshot('Lista vault'))).rejects.toThrow(/paused/)
})
