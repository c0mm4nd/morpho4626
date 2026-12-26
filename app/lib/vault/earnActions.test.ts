import { generalAdapter1Abi, type BundlerCall } from '@morpho-org/bundler-sdk-viem'
import { vaultBundler } from './shareProtection'
import { decodeFunctionData, erc4626Abi, type Address, type PublicClient } from 'viem'
import { describe, expect, it } from 'vitest'
import { checkPlan } from '@/lib/tx/guarded'
import { planEarn, quoteEarn, readEarn, subAccount, type EarnState } from './earnActions'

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
    chainId: 1, shareDecimals: 6, assetBalance: 100n, shares: 91n, maxDeposit: 100n, maxWithdraw: 100n, maxRedeem: 91n, userAssets: 100n,
    liquidityMinimum: undefined, minimum: 0n, controlled: false, rounded: false, blockNumber: 1n, queue: kind === 'Lista vault' || kind === 'Euler Earn' ? 2n : undefined,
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
    expect(planEarn({ ...s, maxRedeem: 0n }, { ...exit, isMax: false, amount: 1n }).steps).toHaveLength(1)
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
  for (const input of [deposit, exit]) {
    expect(planEarn({ ...s, liquidityMinimum: 101n }, input).error).toMatch(/Liquidity minimum/)
  }
  expect(planEarn({ ...s, minimum: 101n }, deposit).error).toMatch(/minimum/)
  expect(planEarn({ ...s, userAssets: 101n, maxWithdraw: 101n }, exit).steps[0]).toMatchObject({ call: { functionName: 'redeem' } })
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

describe('ERC-4626 execution quotes', () => {
  function prices(minted: bigint, burned: bigint, redeemed?: bigint) {
    return { readContract: async ({ functionName, args, blockNumber }: { functionName: string; args: bigint[]; blockNumber: bigint }) => {
      expect(blockNumber).toBe(1n)
      if (functionName === 'previewDeposit') return minted
      if (functionName === 'previewWithdraw') return burned
      expect(functionName).toBe('previewRedeem')
      return redeemed ?? args[0]
    } } as unknown as PublicClient
  }
  const s = { ...snapshot('Spark Savings'), maxDeposit: 100000n, assetBalance: 100000n,
    shares: 50000n, userAssets: 50000n, maxRedeem: 50000n, maxWithdraw: 50000n }
  const enter = { ...deposit, amount: 10000n }
  const partial = { ...exit, amount: 10000n, isMax: false }

  it('withdraws the full fUSDC cash cap with GA1 when the burn exceeds maxRedeem by one', async () => {
    const state = { ...snapshot('Fluid fToken'), shares: 8090660n, userAssets: 9999999n,
      maxWithdraw: 3000000n, maxRedeem: 2427198n }
    const input = { ...partial, amount: state.maxWithdraw, requested: state.userAssets }
    const client = { readContract: async ({ functionName, args }: { functionName: string; args: bigint[] }) => {
      if (functionName === 'previewWithdraw') {
        expect(args[0]).toBe(3000000n)
        return 2427199n
      }
      expect(functionName).toBe('previewRedeem')
      return args[0] === 2427199n ? 3000000n : 6999999n
    } } as unknown as PublicClient
    const plan = await quoteEarn(client, state, input)
    const transfer = 2427199n + 242n
    const price = state.maxWithdraw * 10n ** 27n / transfer
    expect(plan).toMatchObject({ sharesSpent: 2427199n, assetsReceived: 3000000n, limits: { transfer, price } })
    const [approval, bundle] = plan.steps
    expect(approval).toMatchObject({ amount: transfer, token: vault })
    if (bundle?.kind !== 'call') throw Error()
    const calls = bundle.call.args![0] as BundlerCall[]
    expect(decodeFunctionData({ data: calls[1]!.data, abi: generalAdapter1Abi })).toMatchObject({
      functionName: 'erc4626Withdraw', args: [vault, state.maxWithdraw, price, user, vaultBundler(1)!.generalAdapter1],
    })
    expect((await quoteEarn(client, state, { ...input, amount: 3000001n })).steps).toEqual([])
    expect((await quoteEarn(client, { ...state, shares: 2427198n }, input)).steps).toEqual([])
  })

  it('shows the quoted loss even on a blocked EVC deposit', async () => {
    const plan = await quoteEarn(prices(87n, 0n, 98n), { ...snapshot('Euler EVK'), shares: 0n, userAssets: 0n }, deposit)
    expect(plan).toMatchObject({ conversion: { shares: 87n, redeemable: 98n, nextAssets: 98n, rounding: 'block' }, steps: [] })
    expect(plan.error).toMatch(/too small/)
  })

  it.each([['deposit', 10000n], ['withdraw', 10001n], ['redeem', 50000n]] as const)('routes %s through GA1 with bounded approval', async (operation, transfer) => {
    const input = operation === 'deposit' ? enter : operation === 'withdraw' ? partial : exit
    const plan = await quoteEarn(prices(10000n, 10000n), s, input)
    const { bundler3, generalAdapter1 } = vaultBundler(1)!
    const [approve, bundle] = plan.steps
    expect(approve).toMatchObject({ amount: transfer, token: operation === 'deposit' ? asset : vault, spender: generalAdapter1 })
    if (bundle?.kind !== 'call') throw Error()
    expect(bundle.call.address).toBe(bundler3)
    const calls = bundle.call.args![0] as BundlerCall[]
    const decoded = calls.map(call => decodeFunctionData({ data: call.data, abi: generalAdapter1Abi }))
    expect(decoded[0]).toMatchObject({ functionName: 'erc20TransferFrom', args: [operation === 'deposit' ? asset : vault, generalAdapter1, transfer] })
    expect(decoded[1]?.args?.[2]).toBe(plan.limits!.price)
    expect(decoded[1]?.args?.[3]).toBe(user)
    if (operation !== 'deposit') expect(decoded[1]?.args?.[4]).toBe(generalAdapter1)
    if (operation === 'withdraw') expect(decoded[2]?.functionName).toBe('erc20Transfer')
  })

  it('keeps the original limit while allowing better quotes, never reprices a worse quote', async () => {
    const preview = await quoteEarn(prices(10000n, 0n), s, enter)
    for (const n of [10010n, 9999n, 9998n]) {
      const next = await quoteEarn(prices(n, 0n), s, enter, preview)
      expect(next.limits).toEqual(preview.limits)
      if (n === 9998n) expect(() => checkPlan(preview, next)).toThrow(/Share/)
      else expect(() => checkPlan(preview, next)).not.toThrow()
    }
    const withdraw = await quoteEarn(prices(0n, 10000n), s, partial)
    const worse = await quoteEarn(prices(0n, 10002n), s, partial, withdraw)
    expect(() => checkPlan(withdraw, worse)).toThrow(/Share/)
  })

  it('uses direct exact withdraw when the typed amount matches the balance on a chain without GA1', async () => {
    const plan = await quoteEarn(prices(0n, s.shares), { ...s, chainId: 123456789 }, { ...partial, amount: s.userAssets })
    expect(plan.steps).toMatchObject([{ call: { address: vault, functionName: 'withdraw', args: [s.userAssets, user, user] } }])
  })
})
