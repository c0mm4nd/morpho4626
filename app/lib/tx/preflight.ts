import { createPublicClient, type FallbackTransport, encodeFunctionData, erc20Abi, hexToBigInt, type Address, type Hex, type PublicClient } from 'viem'
import type { TxStep } from './useTxFlow'

type Approval = Extract<TxStep, { kind: 'approve' }>

export function approveData(step: Approval) {
  return encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [step.spender, step.amount] })
}

export function checkApproval(data?: Hex) {
  // Mainnet USDT and some other ERC-20s return no bytes on success.
  if (data && data !== '0x' && hexToBigInt(data) !== 1n) throw new Error('Approval refused')
}

export function methodNotFound(error: unknown) {
  // Providers may wrap the RPC error in cause or data. Conflicting codes,
  // missing codes and message-only errors must all stop the approval.
  const pending = [error]
  const seen = new Set<object>()
  let found = false
  while (pending.length) {
    const current = pending.pop()
    if (!current || typeof current !== 'object' || seen.has(current)) continue
    seen.add(current)
    if ('code' in current) {
      if (current.code !== -32601) return false
      found = true
    }
    if ('cause' in current) pending.push(current.cause)
    if ('data' in current) pending.push(current.data)
  }
  return found
}

// eth_simulateV1 runs consecutive calls against one ephemeral state, so the
// transfer sees the approval without guessing an ERC-20's storage layout.
export async function preflight(client: PublicClient, account: Address, approval: Approval,
  next: Extract<TxStep, { kind: 'call' | 'raw' }>) {
  const operation = next.kind === 'call'
    ? { to: next.call.address, data: encodeFunctionData(next.call), value: next.call.value }
    : { to: next.to, data: next.data, value: next.value }
  // viem's fallback throws only the last error. Use its individual transports
  // (configured with zero retries) so a later -32601 cannot mask an outage.
  const clients = client.transport?.type === 'fallback'
    ? (client.transport as PublicClient<FallbackTransport>['transport']).transports.map(endpoint =>
      createPublicClient({ chain: client.chain, transport: () => endpoint }))
    : [client]
  const errors: unknown[] = []
  let simulation
  for (const node of clients) {
    try {
      simulation = await node.simulateCalls({
        account, calls: [{ to: approval.token, data: approveData(approval) }, operation],
      })
      break
    } catch (error) {
      errors.push(error)
    }
  }
  if (!simulation) {
    // The ordinary simulation after approval remains mandatory on this path.
    if (errors.length && errors.length === clients.length && errors.every(methodNotFound)) return
    throw new Error('Preflight failed. No approval was sent. Please retry later.', { cause: new AggregateError(errors) })
  }
  // A completed simulation is authoritative, including an on-chain revert.
  const [grant, result] = simulation.results
  if (grant.status !== 'success') throw new Error('Approval simulation failed.')
  checkApproval(grant.data)
  if (result.status !== 'success') {
    throw new Error(`${next.label} failed in simulation. No approval was sent. Check the amount and protocol limits.`)
  }
}
