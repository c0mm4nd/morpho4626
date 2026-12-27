import { toast } from 'sonner'
import { createPublicClient, fallback, http, RpcRequestError, encodeEventTopics, toHex, encodeFunctionData, erc20Abi, parseAbi, type Address } from 'viem'
import { beforeEach, expect, it, vi } from 'vitest'
import { guardedSteps } from './guarded'
import { useTxFlow, type TxStep } from './useTxFlow'

const { wallet, actions, state, getQueryData } = vi.hoisted(() => ({
  getQueryData: vi.fn(),
  wallet: { address: '0x1111111111111111111111111111111111111111', chainId: 1, connector: { id: 'test', uid: 'test', getProvider: vi.fn() } },
  actions: {
    chain: undefined as { id: number } | undefined,
    transport: undefined as unknown, getBlock: vi.fn(), switchChain: vi.fn(), getCode: vi.fn(), simulateCalls: vi.fn(), call: vi.fn(), readContract: vi.fn(), sendTransaction: vi.fn(), simulateContract: vi.fn(),
    waitForTransactionReceipt: vi.fn(), writeContract: vi.fn(),
  },
  state: { values: [] as unknown[], index: 0 },
}))

// Render the hook again after each completed wallet interaction, without a DOM.
vi.mock('react', () => ({
  useCallback: (fn: unknown) => fn,
  useState(initial: unknown) {
    const i = state.index++
    state.values[i] ??= initial
    return [state.values[i], (next: unknown) => {
      state.values[i] = typeof next === 'function' ? next(state.values[i]) : next
    }]
  },
}))
vi.mock('wagmi', () => ({ useAccount: () => wallet, useConfig: () => ({}) }))
vi.mock('wagmi/actions', () => ({
  ...actions, getPublicClient: () => actions, getAccount: () => wallet,
  waitForTransactionReceipt: async () => { throw new Error('nonce too low') },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/data/display', () => ({ explorerUrl: () => undefined }))
vi.mock('@tanstack/react-query', () => ({
  onlineManager: { isOnline: () => true }, useQueryClient: () => ({ getQueryData, invalidateQueries: vi.fn() }),
}))

function render(chainId = 1) {
  state.index = 0
  return useTxFlow(chainId)
}

const token: Address = '0x2222222222222222222222222222222222222222'
const spender: Address = '0x3333333333333333333333333333333333333333'
const approval: TxStep = { kind: 'approve', label: 'Approve', token, spender, amount: 12016n }
const operation: TxStep = { kind: 'call', label: 'Operate', call: { address: spender, functionName: 'operate', abi: parseAbi(['function operate()']) } }

beforeEach(() => {
  vi.resetAllMocks()
  wallet.connector.getProvider.mockResolvedValue({ request: async () => ({}) })
  wallet.chainId = 1
  actions.chain = undefined
  actions.transport = undefined
  actions.getBlock.mockImplementation(async () => ({ number: 100n, timestamp: BigInt(Math.floor(Date.now() / 1000)) }))
  getQueryData.mockImplementation(([protocol, key, chainId]) => {
    if (protocol === 'aave' && key === 'markets') {
      return { markets: [spender, token, wallet.address].map(address => ({
        chain: { chainId }, address, supplyReserves: [token, spender].map(address => ({ underlyingToken: { address } })),
      })) }
    }
  })
  state.values = []
  actions.simulateCalls.mockResolvedValue({ block: { number: 101n }, results: [{ status: 'success', data: '0x' }, { status: 'success' }] })
  actions.call.mockResolvedValue({ data: '0x' })
  actions.simulateContract.mockResolvedValue({ request: {} })
  actions.waitForTransactionReceipt.mockResolvedValue({ status: 'success' })
  actions.readContract.mockResolvedValue(0n)
})

it.each(['simulation', 'refusal', 'revert'])('offers a retryable approve(0) after %s failure', async failure => {
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(12016n)
  if (failure === 'simulation') actions.simulateContract.mockRejectedValueOnce(Error())
  if (failure === 'refusal') actions.writeContract.mockRejectedValueOnce(Error())
  if (failure === 'revert') actions.waitForTransactionReceipt.mockResolvedValueOnce({ status: 'success' })
    .mockResolvedValueOnce({ status: 'reverted' })
  expect(await render().run([approval, operation])).toBe(false)
  expect(render(56).steps.some(s => s.revoke)).toBe(false)
  const cleanup = () => render().steps.find(s => s.revoke)?.revoke?.()
  actions.readContract.mockResolvedValueOnce(12016n).mockResolvedValueOnce(12016n)
  actions.sendTransaction.mockRejectedValueOnce(Error('Declined cleanup'))
  expect(await cleanup()).toBe(false)
  expect(await cleanup()).toBe(true)
  expect(actions.sendTransaction).toHaveBeenLastCalledWith({}, {
    account: wallet.address, chainId: 1, to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, 0n] }),
  })
  expect(render().steps.some(s => s.revoke)).toBe(false)
})

it('excludes skipped approvals and recovers new approvals after a failed bundle', async () => {
  const raw: TxStep = { kind: 'raw', label: 'Bundle', to: spender, data: '0x' }
  actions.call.mockRejectedValue(Error())
  actions.readContract.mockResolvedValueOnce(12016n)
  expect(await render().run([approval, raw])).toBe(false)
  expect(render().steps.some(s => s.revoke)).toBe(false)
  actions.call.mockResolvedValueOnce({ data: '0x' })
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  expect(await render().run([approval, raw])).toBe(false)
  expect(render().steps.filter(s => s.revoke)).toHaveLength(1)
})

it('simulates the grant and operation together and stops before a wallet request on failure', async () => {
  actions.simulateCalls.mockResolvedValue({ block: { number: 101n }, results: [{ status: 'success', data: '0x' }, { status: 'failure' }] })
  expect(await render().run([approval, operation])).toBe(false)
  expect(actions.simulateCalls).toHaveBeenCalledWith({
    account: wallet.address, calls: [
      { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, 12016n] }) },
      { to: spender, data: encodeFunctionData(operation.call) },
    ],
  })
  expect(actions.sendTransaction).not.toHaveBeenCalled()
  expect(actions.writeContract).not.toHaveBeenCalled()
  expect(render().steps.some(s => s.revoke)).toBe(false)
})

it('removes a consumed grant after a successful retry and skips stale revoke clicks', async () => {
  const supply = { ...approval, amount: 200000000000000000n }
  actions.simulateCalls.mockResolvedValue({ block: { number: 101n }, results: [{ status: 'success', data: '0x' }, { status: 'success' }] })
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(supply.amount).mockResolvedValueOnce(supply.amount)
  actions.writeContract.mockRejectedValueOnce(Error('Rejected supply'))
  expect(await render().run([supply, operation])).toBe(false)
  const stale = render().steps.find(s => s.revoke)!.revoke!
  expect(await render().run([supply, operation])).toBe(true)
  expect(render().steps.some(s => s.revoke)).toBe(false)
  await stale()
  expect(actions.sendTransaction).toHaveBeenCalledTimes(1)
  expect(actions.writeContract).toHaveBeenCalledTimes(2)
})

it('checks every recovery entry and preserves positive and unreadable allowances', async () => {
  const other = { ...approval, token: spender, spender: token }
  for (const step of [approval, other]) {
    actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(step.amount)
    actions.writeContract.mockRejectedValueOnce(Error('Declined'))
    expect(await render().run([step, operation])).toBe(false)
  }
  actions.readContract.mockRejectedValueOnce(Error('RPC unavailable')).mockResolvedValueOnce(1n)
  expect(await render().run([operation])).toBe(true)
  expect(render().steps.filter(s => s.revoke)).toHaveLength(2)
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(1n)
  expect(await render().run([operation])).toBe(true)
  const left = render().steps.filter(s => s.revoke)
  expect(left).toHaveLength(1)
  expect(left[0]!.label).toContain('spender ' + token)
})

it.each([
  [-32601, 'Method not found', true],
  [-32601, 'Unknown RPC', true],
  [-32601, 'The method eth_simulateV1 does not exist', true],
  [-32603, 'The method eth_simulateV1 does not exist', false],
  [4200, 'The method eth_simulateV1 does not exist', false],
  [429, 'The method eth_simulateV1 does not exist', false],
  [-32603, 'upstream timeout', false],
  [-32603, 'eth_simulateV1 temporarily unavailable', false],
  [-32004, 'eth_simulateV1 not available right now', false],
  [4200, 'rate limited', false],
  [429, 'Too many requests', false],
] as const)('handles eth_simulateV1 error %i %s before approval', async (code, message, fallback) => {
  actions.simulateCalls.mockRejectedValueOnce(new RpcRequestError({
    url: 'https://rpc.example', body: { method: 'eth_simulateV1' }, error: { code, message },
  }))
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  expect(await render().run([approval, operation])).toBe(fallback)
  expect(actions.sendTransaction).toHaveBeenCalledTimes(fallback ? 1 : 0)
  expect(actions.simulateContract).toHaveBeenCalledTimes(fallback ? 1 : 0)
  expect(actions.writeContract).toHaveBeenCalledTimes(fallback ? 1 : 0)
  if (!fallback) expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/No approval.*retry/))
})

it.each([
  [new Error('wrapped', { cause: { data: { code: -32601 } } }), true],
  [{ data: { cause: { code: -32601 } } }, true],
  [{ cause: { data: { code: -32603 } } }, false],
  [{ code: 429, cause: { code: -32601 } }, false],
  [{ code: -32601, data: { code: 4200 } }, false],
  [{ data: { code: '-32601' } }, false],
  [Error('Method not supported'), false],
] as const)('checks wrapped preflight error %o before granting allowance', async (error, fallback) => {
  actions.simulateCalls.mockRejectedValueOnce(error)
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  expect(await render().run([approval, operation])).toBe(fallback)
  expect(actions.sendTransaction).toHaveBeenCalledTimes(fallback ? 1 : 0)
  expect(actions.writeContract).toHaveBeenCalledTimes(fallback ? 1 : 0)
})

it('still requires the operation simulation after a -32601 fallback', async () => {
  actions.simulateCalls.mockRejectedValueOnce({ cause: { code: -32601 } })
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  actions.simulateContract.mockRejectedValueOnce(Error('Operation reverted'))
  expect(await render().run([approval, operation])).toBe(false)
  expect(actions.sendTransaction).toHaveBeenCalledOnce()
  expect(actions.simulateContract).toHaveBeenCalledOnce()
  expect(actions.writeContract).not.toHaveBeenCalled()
  expect(render().steps.some(step => step.revoke)).toBe(true)
})

it('keeps a refused final revoke independently retryable after successful repayment', async () => {
  const revoke = { ...approval, amount: 0n }
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
    .mockResolvedValueOnce(12n).mockResolvedValueOnce(12n)
  actions.sendTransaction.mockResolvedValueOnce('0x01').mockRejectedValueOnce(Error('Declined cleanup'))
  expect(await render().run([approval, operation, revoke])).toBe(false)
  expect(await render().steps.find(step => step.revoke)?.revoke?.()).toBe(true)
  expect(actions.writeContract).toHaveBeenCalledTimes(1)
  expect(actions.sendTransaction).toHaveBeenCalledTimes(3)
  expect(render().steps.some(step => step.revoke)).toBe(false)
})

const bundle: TxStep = { kind: 'raw', label: 'Bundle', to: spender, data: '0x1234' }

it.each([approval, operation, bundle])('reports the mined revert and hash for $kind without wagmi replay', async step => {
  const sent = '0x01'
  const mined = '0x' + 'ab'.repeat(32)
  actions.sendTransaction.mockResolvedValueOnce(sent)
  actions.writeContract.mockResolvedValueOnce(sent)
  actions.waitForTransactionReceipt.mockResolvedValueOnce({ status: 'reverted', transactionHash: mined })
  expect(await render().run([step])).toBe(false)
  expect(actions.waitForTransactionReceipt).toHaveBeenCalledWith(expect.objectContaining({ hash: sent }))
  expect(render().steps[0]).toMatchObject({ status: 'error', label: `${step.label} (reverted)`, hash: mined })
  expect(toast.error).toHaveBeenCalledWith(`Transaction reverted. Transaction hash ${mined}`)
  expect(toast.success).not.toHaveBeenCalled()
})

it('keeps the submitted hash and RPC error when no receipt was observed', async () => {
  actions.sendTransaction.mockResolvedValueOnce('0x01')
  actions.waitForTransactionReceipt.mockRejectedValueOnce(Error('RPC unavailable'))
  expect(await render().run([bundle])).toBe(false)
  expect(render().steps[0]).toMatchObject({ hash: '0x01', label: 'Bundle', status: 'error' })
  expect(toast.error).toHaveBeenCalledWith('RPC unavailable')
})

it('checks the position after simulation when the bundle is the first signature', async () => {
  const beforeSign = vi.fn().mockRejectedValue(Error('Position changed'))
  expect(await render().run([{ ...bundle, beforeSign }])).toBe(false)
  expect(actions.call).toHaveBeenCalledBefore(beforeSign)
  expect(actions.sendTransaction).not.toHaveBeenCalled()
})

const sign: TxStep = { kind: 'task', wallet: true, label: 'Sign', run: async () => [bundle] }
const approveCall = (amount: bigint) => ({
  to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }),
})

const maxRepay = { ...approval, ...operation, kind: 'repayAll' as const, beforeSign: vi.fn() }

it('never splits a Max repayment after an atomic simulation fails', async () => {
  const request = vi.fn().mockResolvedValue({ '0x1': { atomic: { status: 'supported' } } })
  wallet.connector.getProvider.mockResolvedValue({ request })
  actions.simulateCalls.mockRejectedValue(Error('Batch simulation failed'))
  expect(await render().run([maxRepay])).toBe(false)
  expect(request).toHaveBeenCalledOnce()
  expect(actions.simulateCalls).toHaveBeenCalledOnce()
  expect(actions.sendTransaction).not.toHaveBeenCalled()
  expect(actions.writeContract).not.toHaveBeenCalled()
})

it.each([-1n, 1n])('blocks a change of %s to K before even checking the wallet type', async delta => {
  const preview = { steps: [maxRepay], repayAll: 12004n }
  const fresh = { ...preview, steps: [{ ...maxRepay, amount: approval.amount + delta }] }
  expect(await render().run(guardedSteps(preview, async () => fresh))).toBe(false)
  expect(wallet.connector.getProvider).not.toHaveBeenCalled()
  expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/budget changed/))
  expect(actions.sendTransaction).not.toHaveBeenCalled()
})

it.each([0n, approval.amount - 1n, approval.amount, approval.amount + 1n])(
  'always mines fresh EOA Max approvals from %s, then checks the position and exact allowance before signing', async existing => {
    const order: string[] = []
    const settle = vi.fn(() => 'Repaid')
    const beforeSign = vi.fn(async () => { order.push('position') })
    const allowances = [existing, 0n, 0n, approval.amount, approval.amount, 10n, 0n]
    actions.readContract.mockImplementation(async () => {
      order.push('read')
      return allowances.shift()
    })
    actions.sendTransaction.mockImplementation(async () => { order.push('approve') })
    actions.simulateContract.mockImplementation(async () => { order.push('simulate'); return { request: {} } })
    actions.writeContract.mockImplementation(async () => { order.push('repay') })
    expect(await render().run([{ ...maxRepay, beforeSign, settle }])).toBe(true)
    expect(order).toEqual([
      'read', 'position', 'approve', 'read', 'read', 'position', 'approve', 'read',
      'simulate', 'position', 'read', 'repay', 'read', 'approve', 'read',
    ])
    expect(actions.readContract.mock.calls[4][0]).toMatchObject({
      address: token, functionName: 'allowance', args: [wallet.address, spender], blockTag: 'latest',
    })
    expect(actions.sendTransaction.mock.calls.map(([, tx]) => tx)).toMatchObject([
      approveCall(0n), approveCall(approval.amount), approveCall(0n),
    ])
    expect(actions.simulateCalls).toHaveBeenCalledTimes(1)
    expect(settle).toHaveBeenCalledOnce()
    expect(render().steps.some(step => step.revoke)).toBe(false)
  })

it.each([0n, approval.amount - 1n, approval.amount + 1n, undefined])(
  'blocks a changed or unreadable EOA Max allowance (%s) after simulation and offers recovery', async changed => {
    actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
    if (changed == null) actions.readContract.mockRejectedValueOnce(Error('RPC unavailable'))
    else actions.readContract.mockResolvedValueOnce(changed)
    expect(await render().run([maxRepay])).toBe(false)
    expect(actions.simulateContract).toHaveBeenCalledOnce()
    expect(actions.writeContract).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/allowance changed|RPC unavailable/))
    expect(render().steps.some(step => step.revoke)).toBe(true)
  })

it('never reuses a matching allowance restored by another app after the reset', async () => {
  actions.readContract.mockResolvedValueOnce(approval.amount).mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  expect(await render().run([maxRepay])).toBe(false)
  expect(actions.sendTransaction).toHaveBeenCalledTimes(1)
  expect(actions.writeContract).not.toHaveBeenCalled()
})

it.each([{ scaledPrincipal: 99n }, { scaledPrincipal: 101n }, { repayCollateral: 199n }])(
  'stops when the confirmed position changes after EOA approval (%o)', async change => {
    const preview = { steps: [maxRepay], repayAll: 12004n, scaledPrincipal: 100n, repayCollateral: 200n }
    const rebuild = vi.fn(async () => actions.simulateContract.mock.calls.length ? { ...preview, ...change } : preview)
    actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(0n)
      .mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
    expect(await render().run(guardedSteps(preview, rebuild))).toBe(false)
    expect(rebuild).toHaveBeenCalledTimes(4)
    expect(actions.writeContract).not.toHaveBeenCalled()
    expect(render().steps.some(step => step.revoke)).toBe(true)
  })

it('keeps the fresh grant recoverable after the signed EOA Max payment reverts', async () => {
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(0n)
    .mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount).mockResolvedValueOnce(approval.amount)
  actions.waitForTransactionReceipt.mockResolvedValueOnce({ status: 'success' }).mockResolvedValueOnce({ status: 'success' })
    .mockResolvedValueOnce({ status: 'reverted', transactionHash: '0x01' })
  expect(await render().run([maxRepay])).toBe(false)
  expect(actions.writeContract).toHaveBeenCalledOnce()
  expect(render().steps.some(step => step.revoke)).toBe(true)
})

it.each([20_000_000_000_000_000n, 2_000_000n])('resets a rejected grant of %s before a smaller bundle retry', async amount => {
  const reject: TxStep = { ...sign, run: async () => { throw Error('Signature rejected') } }
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(amount)
  expect(await render().run([{ ...approval, amount }, reject])).toBe(false)
  const exact = amount / 2n
  actions.readContract.mockResolvedValueOnce(amount).mockResolvedValueOnce(0n)
    .mockResolvedValueOnce(0n).mockResolvedValueOnce(exact)
  expect(await render().run([{ ...approval, amount: exact }, sign])).toBe(true)
  expect(actions.sendTransaction.mock.calls.map(([, tx]) => tx)).toMatchObject([
    approveCall(amount), approveCall(0n), approveCall(exact), { to: spender, data: bundle.data },
  ])
  expect(render().steps.some(step => step.revoke)).toBe(false)
})

it('resets a smaller nonzero allowance before simulating and approving the exact amount', async () => {
  actions.readContract.mockResolvedValueOnce(1n).mockResolvedValueOnce(0n)
    .mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  expect(await render().run([approval, operation])).toBe(true)
  expect(actions.sendTransaction.mock.calls.map(([, tx]) => tx)).toMatchObject([approveCall(0n), approveCall(approval.amount)])
  expect(actions.simulateCalls).toHaveBeenCalledTimes(1)
  expect(actions.readContract).toHaveBeenCalledTimes(5)
})

it.each([operation, bundle])('clears a remainder even when the exact approval was reused for $kind', async step => {
  actions.readContract.mockResolvedValueOnce(approval.amount).mockResolvedValueOnce(1n).mockResolvedValueOnce(0n)
  expect(await render().run([approval, step])).toBe(true)
  expect(actions.sendTransaction).toHaveBeenLastCalledWith({}, expect.objectContaining(approveCall(0n)))
  expect(actions.readContract).toHaveBeenCalledTimes(3)
})

it('keeps a reused grant recoverable when the post-bundle allowance read fails', async () => {
  actions.readContract.mockResolvedValueOnce(approval.amount).mockRejectedValueOnce(Error('RPC unavailable'))
  expect(await render().run([approval, sign])).toBe(false)
  expect(render().steps.some(s => s.revoke)).toBe(true)
  expect(actions.sendTransaction).toHaveBeenCalledTimes(1)
})

it('stops before signing if a mined approval differs from the exact amount', async () => {
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount + 1n)
  const run = vi.fn()
  expect(await render().run([approval, { ...sign, run }])).toBe(false)
  expect(run).not.toHaveBeenCalled()
  expect(render().steps.some(s => s.revoke)).toBe(true)
})

it('keeps a reused Euler grant recoverable on refusal', async () => {
  actions.readContract.mockResolvedValue(approval.amount)
  actions.simulateContract.mockResolvedValue({ request: {} })
  actions.writeContract.mockRejectedValue(Error('declined'))
  expect(await render().run([{ ...approval, recoverReused: true }, operation])).toBe(false)
  expect(render().steps.some(s => s.revoke)).toBe(true)
})

it('continues cleanup after a mined transaction fails result verification', async () => {
  const verify = vi.fn().mockRejectedValue(Error('Missing transfers'))
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
    .mockResolvedValueOnce(1n).mockResolvedValueOnce(0n)
  actions.simulateContract.mockResolvedValue({ request: {} })
  expect(await render().run([approval, { ...operation, verify }])).toBe(false)
  expect(verify).toHaveBeenCalledTimes(1)
  expect(actions.sendTransaction).toHaveBeenCalledTimes(2)
  expect(render().steps.map(s => s.status)).toEqual(['done', 'error', 'done'])
  expect(render().steps[1].label).toMatch(/Mined, verification failed/)
})

it('keeps a failed atomic hash without falling back to individual sends', async () => {
  const hash = '0x1234'
  const step: TxStep = { kind: 'atomic', permissions: [], label: 'Batch', verify: vi.fn(), send: async (checkWallet, report) => {
    checkWallet()
    report(hash)
    throw Error('Atomic batch reverted')
  } }
  expect(await render().run([step])).toBe(false)
  expect(render().steps[0]).toMatchObject({ status: 'error', hash })
  expect(actions.sendTransaction).not.toHaveBeenCalled()
  expect(actions.writeContract).not.toHaveBeenCalled()
})

it('waits for a mined atomic receipt before verifying settlement', async () => {
  const hash = '0x1234', receipt = { status: 'success', transactionHash: hash }
  const verify = vi.fn().mockResolvedValue('Verified')
  actions.waitForTransactionReceipt.mockResolvedValue(receipt)
  expect(await render().run([{ kind: 'atomic', permissions: [], label: 'Batch', send: async () => hash, verify }])).toBe(true)
  expect(verify).toHaveBeenCalledWith(receipt)
  expect(render().steps[0]).toMatchObject({ status: 'done', hash, label: 'Verified' })
})

it.each(['split', 'partial', 'false success', 'unknown'])('reads every distinct approval and disables the wallet after %s execution', async mode => {
  const { atomicWallet, batchRequest, sendBatch } = await import('./atomic')
  const hash = ('0x' + '12'.repeat(32)) as `0x${string}`
  const request = vi.fn(async ({ method }) => {
    if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: 'supported' } } }
    if (method === 'wallet_sendCalls') return { id: 'batch' }
    if (mode === 'unknown') throw Error('Unable to query wallet')
    return { id: 'batch', chainId: '0x1', status: 200, atomic: mode !== 'split',
      receipts: Array(mode === 'partial' ? 2 : 1).fill({ transactionHash: hash }) }
  })
  const provider = { request }
  const walletId = 'wallet-' + mode
  wallet.connector.id = walletId
  const owner = wallet.address as Address
  const grant = { token, spender, kind: 'allowance' as const, amount: 200000000000000000n }
  const verify = vi.fn().mockRejectedValue(Error('Missing swap'))
  actions.waitForTransactionReceipt.mockResolvedValue({ status: 'success', transactionHash: hash })
  actions.readContract.mockResolvedValueOnce(grant.amount).mockResolvedValueOnce(0n).mockRejectedValueOnce(Error('RPC'))
  const step: TxStep = { kind: 'atomic', permissions: [grant, { ...grant, spender: owner }, grant, { ...grant, token: spender }],
    label: 'Batch', verify, send: async (_, report) => sendBatch(provider, batchRequest(owner, 1, [operation.call]), report, walletId) }
  expect(await atomicWallet(provider, owner, 1, walletId)).toBe(true)
  expect(await render().run([step])).toBe(false)
  expect(actions.readContract).toHaveBeenCalledTimes(3)
  expect(actions.sendTransaction).not.toHaveBeenCalled()
  expect(verify).toHaveBeenCalledTimes(mode === 'false success' ? 1 : 0)
  const result = render().steps
  expect(result[0].label).toMatch(/disabled/)
  expect(result.filter(s => s.revoke)).toHaveLength(2)
  expect(result[1].label).toContain(grant.amount.toString())
  expect(result[2].label).toMatch(/may remain/)
  expect(await atomicWallet({ request }, owner, 1, walletId)).toBe(false)
  expect(await atomicWallet({ request }, owner, 1, 'different-wallet')).toBe(true)
  actions.readContract.mockResolvedValueOnce(grant.amount)
  expect(await result[1].revoke!()).toBe(true)
  expect(actions.sendTransaction).toHaveBeenLastCalledWith({}, expect.objectContaining({ to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, 0n] }) }))
})

it.each(['cleared', 'debt remains', 'unverified'])('checks the mined share balance for atomic Max (%s)', async result => {
  const hash = '0x' + 'ab'.repeat(32)
  const request = vi.fn().mockResolvedValueOnce({ '0x1': { atomic: { status: 'supported' } } })
    .mockResolvedValueOnce({ id: 'batch' }).mockResolvedValueOnce({ id: 'batch', status: 200, chainId: '0x1',
      atomic: true, receipts: [{ transactionHash: hash }] })
  wallet.connector.id = 'shares-' + result
  wallet.connector.getProvider.mockResolvedValue({ request })
  actions.simulateCalls.mockResolvedValue({ block: { number: 101n }, results: [1, 1, 1, 1, 0].map(n => ({ status: 'success', data: toHex(n) })) })
  actions.waitForTransactionReceipt.mockResolvedValue({ status: 'success', transactionHash: hash, blockNumber: 42n,
    logs: [{ address: token, data: toHex(12004n, { size: 32 }), topics: encodeEventTopics({ abi: erc20Abi,
      eventName: 'Transfer', args: { from: wallet.address as Address, to: spender } }) }] })
  const checkDebt = vi.fn(async () => { if (result !== 'cleared') throw Error(result) })
  const settle = vi.fn(() => 'Debt fully repaid.')
  const cleared = result === 'cleared'
  expect(await render().run([{ ...maxRepay, checkDebt, settle }])).toBe(cleared)
  expect(checkDebt).toHaveBeenCalledWith(actions, 42n)
  expect(settle).toHaveBeenCalledTimes(cleared ? 1 : 0)
  expect(toast.success).toHaveBeenCalledTimes(cleared ? 1 : 0)
  expect(render().steps[0]).toMatchObject({ hash, status: cleared ? 'done' : 'error',
    label: expect.stringContaining(cleared ? 'fully repaid' : result) })
  const { atomicDisabled } = await import('./atomic')
  expect(atomicDisabled(wallet.connector.id)).toBe(false)
})

const readOnlyChains = [100, 146, 324, 1088, 1868, 4326, 5000, 9745, 42220, 43114, 57073, 59144, 534352]
const revoke = { ...approval, amount: 0n, standalone: true }

it.each(readOnlyChains)('allows only standalone revocation on chain %i', async chainId => {
  const task = vi.fn()
  for (const plan of [[approval, operation], [revoke, operation], [{ ...revoke, amount: 1n }], [{ ...revoke, fresh: true }],
    [{ ...revoke, beforeSign: task }], [bundle], [sign], [maxRepay]]) {
    expect(await render(chainId).run(plan)).toBe(false)
    expect(toast.error).toHaveBeenLastCalledWith('This network is read-only.')
  }
  expect(actions.switchChain).not.toHaveBeenCalled()
  expect(actions.readContract).not.toHaveBeenCalled()
  expect(actions.sendTransaction).not.toHaveBeenCalled()
  expect(actions.writeContract).not.toHaveBeenCalled()
  expect(wallet.connector.getProvider).not.toHaveBeenCalled()
  expect(task).not.toHaveBeenCalled()

  wallet.chainId = chainId
  actions.readContract.mockResolvedValueOnce(12n)
  expect(await render(chainId).run([revoke])).toBe(true)
  expect(actions.readContract).toHaveBeenCalledWith({}, expect.objectContaining({
    chainId, address: token, functionName: 'allowance', args: [wallet.address, spender],
  }))
  expect(actions.readContract).toHaveBeenCalledBefore(actions.sendTransaction)
  expect(actions.sendTransaction).toHaveBeenCalledOnce()
  expect(actions.sendTransaction).toHaveBeenCalledWith({}, { account: wallet.address, chainId, ...approveCall(0n) })
  expect(actions.readContract).toHaveBeenCalledTimes(2)
})

it.each([1, 100])('never revokes zero or unreadable allowances on chain %i', async chainId => {
  wallet.chainId = chainId
  actions.readContract.mockRejectedValueOnce(Error('RPC unavailable')).mockResolvedValueOnce(undefined)
  expect(await render(chainId).run([revoke])).toBe(false)
  expect(await render(chainId).run([revoke])).toBe(false)
  expect(await render(chainId).run([revoke])).toBe(true)
  expect(render(chainId).steps[0]?.status).toBe('skipped')
  expect(actions.call).not.toHaveBeenCalled()
  expect(actions.sendTransaction).not.toHaveBeenCalled()
})

it.each([
  // Base USDC supply probe, then both endpoints in each 1.1 s jitter round.
  [8453, 75_939_878, 75_939_879, true],
  [8453, 75_939_882, 75_939_890, true], [8453, 75_939_896, 75_939_896, true],
  [8453, 75_939_901, 75_939_907, true], [8453, 75_939_909, 75_939_913, true],
  // Recorded parents with heads advanced by the observed 197, 186 and 196 s.
  [480, 39_520_525, 39_520_426, false],
  [196, 79_607_643, 79_607_457, false],
  [56, 141_797_215, 141_796_779, false],
  // Only lag is bounded. Include the two-block minimum and fractional rounding.
  [8453, 100, 161, true],
  [8453, 100, 40, true], [8453, 100, 39, false],
  [1, 100, 98, true], [1, 100, 97, false],
  [42161, 100, 58, true], [42161, 100, 57, false],
] as const)('checks chain %i head %i against simulation parent %i before signing', async (chainId, head, parent, expected) => {
  wallet.chainId = chainId
  actions.chain = { id: chainId }
  actions.getBlock.mockResolvedValue({ number: BigInt(head), timestamp: BigInt(Math.floor(Date.now() / 1000)) })
  actions.simulateCalls.mockResolvedValue({
    block: { number: BigInt(parent + 1) }, results: [{ status: 'success', data: '0x1' }, { status: 'success' }],
  })
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  expect(await render(chainId).run([approval, operation])).toBe(expected)
  expect(actions.sendTransaction).toHaveBeenCalledTimes(expected ? 1 : 0)
  expect(actions.writeContract).toHaveBeenCalledTimes(expected ? 1 : 0)
})

// Adapted from the rpcimpact replay. Pass the transport too, since copying
// simulateCalls alone hides the individual endpoints from the flow.
it.each([
  [-32603, -32601, false],
  [-32004, -32601, false],
  [429, -32601, false],
  [-32601, -32603, false],
  [-32601, -32601, true],
  [-32603, 'success', true],
  [-32601, 'revert', false],
  ['success', 'unused', true],
  ['revert', 'unused', false],
  [-32601, 'behind', false],
  [-32601, 'old simulation', false],
  ['stalled', 'stalled', false],
  ['stalled', -32601, false],
  ['missing head', -32601, false],
  ['missing block', 'success', true],
  ['stalled', 'success', true],
] as const)('checks each RPC before approving (%s then %s)', async (first, second, expected) => {
  const attempts: (number | string)[] = []
  const heads: (number | string)[] = []
  const labels: string[] = []
  const endpoint = (url: string, response: number | string) => http(url, {
    fetchFn: async (_, init) => {
      const { id, method } = JSON.parse(String(init?.body))
      const height = response === 'behind' ? 80 : 100
      if (method === 'eth_getBlockByNumber') {
        labels.push(render(999).steps[0]!.label)
        heads.push(response)
        const timestamp = Math.floor(Date.now() / 1000) - (response === 'stalled' ? 190 : 0)
        const result = response === 'missing head' ? null : { number: toHex(height), timestamp: toHex(timestamp) }
        return Response.json({ jsonrpc: '2.0', id, result })
      }
      expect(method).toBe('eth_simulateV1')
      attempts.push(response)
      const number = response === 'missing block' ? undefined : toHex(response === 'old simulation' ? 81 : 101)
      const payload = typeof response === 'number'
        ? { error: { code: response, message: 'Method not found' } }
        : { result: [{ number, calls: [0, 1, 2].map(i => ({
          status: response === 'revert' && i === 1 ? '0x0' : '0x1', returnData: '0x', gasUsed: '0x5208', logs: [],
        })) }] }
      return Response.json({ jsonrpc: '2.0', id, ...payload })
    },
  })
  const client = createPublicClient({ transport: fallback([
    endpoint('https://custom.example.test', first), endpoint('https://rpc.hyperliquid.xyz/evm', second),
  ]) })
  actions.transport = client.transport
  actions.simulateCalls.mockImplementation(client.simulateCalls)
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  wallet.chainId = 999
  expect(await render(999).run([approval, operation])).toBe(expected)
  expect(attempts).toEqual(second === 'unused' ? [first] : [first, second])
  expect(heads).toEqual(attempts)
  expect(labels).toEqual(second === 'unused' ? ['Approve'] : ['Approve', '正在切换节点复核交易，尚未发送授权'])
  expect(render(999).steps[0]!.label).toBe('Approve')
  expect(actions.sendTransaction).toHaveBeenCalledTimes(expected ? 1 : 0)
  expect(actions.simulateContract).toHaveBeenCalledTimes(expected ? 1 : 0)
  expect(actions.writeContract).toHaveBeenCalledTimes(expected ? 1 : 0)
})

it.each([1, 9745])('blocks an unlisted spender even with a positive allowance on chain %i', async chainId => {
  wallet.chainId = chainId
  getQueryData.mockReturnValue(undefined)
  actions.readContract.mockResolvedValue(12n)
  expect(await render(chainId).run([revoke])).toBe(false)
  expect(actions.sendTransaction).not.toHaveBeenCalled()
  expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/verify the spender/))
})

it('checks the directory again after simulation and blocks a removed spender', async () => {
  actions.readContract.mockResolvedValue(12n)
  actions.call.mockImplementationOnce(async () => {
    getQueryData.mockReturnValue(undefined)
    return { data: '0x' }
  })
  expect(await render().run([revoke])).toBe(false)
  expect(actions.call).toHaveBeenCalledOnce()
  expect(actions.sendTransaction).not.toHaveBeenCalled()
})

it('rechecks an earlier factory result before sending a standalone revoke', async () => {
  getQueryData.mockImplementation(([key, , , , registry]) => key === 'spender-registry' && registry === 'euler' || undefined)
  actions.readContract.mockResolvedValueOnce(12n).mockResolvedValueOnce(false)
  expect(await render().run([revoke])).toBe(false)
  expect(actions.readContract).toHaveBeenLastCalledWith(expect.objectContaining({ functionName: 'isProxy', args: [spender] }))
  expect(actions.sendTransaction).not.toHaveBeenCalled()
})

it('warns about a failed custom grant without offering an unverified cleanup button', async () => {
  getQueryData.mockReturnValue(undefined)
  actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
  actions.writeContract.mockRejectedValueOnce(Error('Declined'))
  expect(await render().run([approval, operation])).toBe(false)
  expect(render().steps.some(step => step.revoke)).toBe(false)
  expect(render().steps.at(-1)?.label).toContain('Cannot verify spender')
})

it.each(['success', 'failure'])('shows slow preflight feedback before signing and restores the label on %s', async status => {
  vi.useFakeTimers()
  try {
    actions.simulateCalls.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 7800))
      return { block: { number: 101n }, results: [{ status: 'success', data: '0x' }, { status }] }
    })
    actions.readContract.mockResolvedValueOnce(0n).mockResolvedValueOnce(approval.amount)
    const result = render().run([approval, operation])
    await vi.advanceTimersByTimeAsync(4999)
    expect(render().steps[0]!.label).toBe('Approve')
    await vi.advanceTimersByTimeAsync(1)
    expect(render().steps[0]!.label).toBe('节点较慢，正在等待，尚未发送授权')
    expect(actions.sendTransaction).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2800)
    expect(await result).toBe(status === 'success')
    expect(render().steps[0]!.label).toBe('Approve')
    expect(actions.sendTransaction).toHaveBeenCalledTimes(status === 'success' ? 1 : 0)
  } finally {
    vi.useRealTimers()
  }
})
