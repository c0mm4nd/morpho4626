import { encodeFunctionData, erc20Abi, parseAbi, type Address } from 'viem'
import { beforeEach, expect, it, vi } from 'vitest'
import { useTxFlow, type TxStep } from './useTxFlow'

const { wallet, actions, state } = vi.hoisted(() => ({
  wallet: { address: '0x1111111111111111111111111111111111111111', chainId: 1 },
  actions: {
    simulateCalls: vi.fn(), call: vi.fn(), readContract: vi.fn(), sendTransaction: vi.fn(), simulateContract: vi.fn(),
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
vi.mock('wagmi/actions', () => ({ ...actions, getPublicClient: () => actions, getAccount: () => wallet }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/data/display', () => ({ explorerUrl: () => undefined }))
vi.mock('@tanstack/react-query', () => ({
  onlineManager: { isOnline: () => true }, useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))

function render(chainId = 1) {
  state.index = 0
  return useTxFlow(chainId)
}

const token: Address = '0x2222222222222222222222222222222222222222'
const spender: Address = '0x3333333333333333333333333333333333333333'
const approval: TxStep = { kind: 'approve', exact: true, label: 'Approve', token, spender, amount: 12016n }
const operation: TxStep = { kind: 'call', label: 'Operate', call: { address: spender, functionName: 'operate', abi: parseAbi(['function operate()']) } }

beforeEach(() => {
  vi.resetAllMocks()
  state.values = []
  actions.simulateCalls.mockRejectedValue(Error('Method not supported'))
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

it('excludes skipped approvals and handles non-exact approvals followed by a failed bundle', async () => {
  const raw: TxStep = { kind: 'raw', label: 'Bundle', to: spender, data: '0x' }
  actions.call.mockRejectedValue(Error())
  actions.readContract.mockResolvedValueOnce(12016n)
  expect(await render().run([approval, raw])).toBe(false)
  expect(render().steps.some(s => s.revoke)).toBe(false)
  expect(await render().run([{ ...approval, exact: false }, raw])).toBe(false)
  expect(render().steps.filter(s => s.revoke)).toHaveLength(1)
})

it('simulates the grant and operation together and stops before a wallet request on failure', async () => {
  actions.simulateCalls.mockResolvedValue({ results: [{ status: 'success', data: '0x' }, { status: 'failure' }] })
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
  actions.simulateCalls.mockResolvedValue({ results: [{ status: 'success', data: '0x' }, { status: 'success' }] })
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

it('does not treat a transient preflight error as an unsupported RPC method', async () => {
  actions.simulateCalls.mockRejectedValueOnce(Error('Temporary RPC outage'))
  expect(await render().run([approval, operation])).toBe(false)
  expect(actions.sendTransaction).not.toHaveBeenCalled()
})
