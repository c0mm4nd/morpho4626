import { BaseError, encodeFunctionData, erc20Abi, hexToBigInt, type Address, type Hex, type PublicClient } from 'viem'
import type { TxStep } from './useTxFlow'

type Approval = Extract<TxStep, { kind: 'approve' }>

export function approveData(step: Approval) {
  return encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [step.spender, step.amount] })
}

export function checkApproval(data?: Hex) {
  // Mainnet USDT and some other ERC-20s return no bytes on success.
  if (data && data !== '0x' && hexToBigInt(data) !== 1n) throw new Error('Approval refused')
}

// eth_simulateV1 runs consecutive calls against one ephemeral state, so the
// transfer sees the approval without guessing an ERC-20's storage layout.
export async function preflight(client: PublicClient, account: Address, approval: Approval,
  next: Extract<TxStep, { kind: 'call' | 'raw' }>) {
  const operation = next.kind === 'call'
    ? { to: next.call.address, data: encodeFunctionData(next.call), value: next.call.value }
    : { to: next.to, data: next.data, value: next.value }
  const simulation = await client.simulateCalls({
    account, calls: [{ to: approval.token, data: approveData(approval) }, operation],
  }).catch((error: unknown) => {
    // Fall back only if the provider lacks this extension. A failed simulation
    // or a transient RPC failure must not silently unlock an approval.
    const unsupported = (e: unknown) => e instanceof Error && (
      ('code' in e && (e.code === -32601 || e.code === -32004 || e.code === 4200)) ||
      /method (?:is )?not (?:supported|found)|eth_simulateV1.*(?:unavailable|not available|not supported|disabled|does not exist)/i.test(e.message))
    if (unsupported(error) || (error instanceof BaseError && error.walk(unsupported))) return
    throw error
  })
  // The regular simulation after approval is always mandatory.
  if (!simulation) return
  const [grant, result] = simulation.results
  if (grant.status !== 'success') throw new Error('Approval simulation failed.')
  checkApproval(grant.data)
  if (result.status !== 'success') {
    throw new Error(`${next.label} failed in simulation. No approval was sent. Check the amount and protocol limits.`)
  }
}
