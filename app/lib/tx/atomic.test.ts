import { decodeFunctionData, encodeFunctionData, erc20Abi, maxUint256, zeroHash, type PublicClient } from 'viem'
import { expect, it, vi } from 'vitest'
import { poolWrites } from '../pool/actions'
import { sendRepayment, type Repayment } from './atomic'

const user = '0x1111111111111111111111111111111111111111'
const token = '0x2222222222222222222222222222222222222222'
const spender = '0x3333333333333333333333333333333333333333'
const step: Repayment = { kind: 'repayAll', label: 'Repay', token, spender, amount: 67067001n,
  call: { address: spender, abi: poolWrites, functionName: 'repay', args: [token, maxUint256, 2n, user] } }

it('signs the entire simulated Max repayment including both resets on the selected chain', async () => {
  const simulateCalls = vi.fn().mockResolvedValue({ results: Array(5).fill({ status: 'success', data: '0x0' })
    .map((r, i) => i === 4 ? r : { ...r, data: '0x1' }) })
  const request = vi.fn().mockResolvedValueOnce({ '0x38': { atomic: { status: 'supported' } } })
    .mockResolvedValueOnce({ id: 'batch' }).mockResolvedValueOnce({ id: 'batch', chainId: '0x38', status: 200,
      atomic: true, receipts: [{ transactionHash: zeroHash }] })
  await sendRepayment({ simulateCalls } as unknown as PublicClient, { request }, 'test', user, 56, step, vi.fn(), vi.fn())
  const batch = request.mock.calls[1][0]
  expect(batch).toMatchObject({ method: 'wallet_sendCalls', params: [{ atomicRequired: true, chainId: '0x38', from: user }] })
  const calls = batch.params[0].calls
  expect(calls).toMatchObject(simulateCalls.mock.calls[0][0].calls.slice(0, 4))
  expect(calls[2]).toMatchObject({ to: spender, data: encodeFunctionData(step.call) })
  expect([0, 1, 3].map(i => decodeFunctionData({ abi: erc20Abi, data: calls[i].data }).args))
    .toEqual([[spender, 0n], [spender, step.amount], [spender, 0n]])
})

it('does not split repayment for a contract wallet without atomic support', async () => {
  const request = vi.fn().mockResolvedValue({ '0x1': { atomic: { status: 'ready' } } })
  const client = { getCode: async () => '0x1234' } as unknown as PublicClient
  await expect(sendRepayment(client, { request }, 'ready', user, 1, step, vi.fn(), vi.fn())).rejects.toThrow(/atomic calls/)
  expect(request).toHaveBeenCalledTimes(1)
})
