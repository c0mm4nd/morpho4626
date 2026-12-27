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

// Milliseconds per block sampled over 100 blocks for chains without viem
// metadata and for BNB and Tempo, whose current cadence is faster.
const blockTimes: Record<number, number> = {
  56: 450, 196: 1000, 999: 1000, 4217: 540, 4663: 130, 5042: 500, 747474: 1000,
}

export async function simulateFresh(client: PublicClient, account: Address, calls: { to: Address; data: Hex; value?: bigint }[]) {
  const interval = blockTimes[client.chain?.id ?? 0] ?? client.chain?.blockTime ?? 1000
  // Allow one block boundary or two seconds of skew between parallel RPCs.
  // Also reject a stalled chain even if all endpoints agree on its height.
  const skew = BigInt(Math.ceil(2000 / interval))
  const maxAge = Math.max(10_000, 3 * interval)
  // viem's fallback throws only the last error. Use its individual transports
  // (configured with zero retries) so a later -32601 cannot mask an outage.
  const clients = client.transport?.type === 'fallback'
    ? (client.transport as PublicClient<FallbackTransport>['transport']).transports.map(endpoint =>
      createPublicClient({ chain: client.chain, transport: () => endpoint }))
    : [client]
  const errors: unknown[] = []
  let latest = 0n
  for (const node of clients) {
    // Follow the read transport's priority. Retain the highest fresh head
    // even when that endpoint cannot simulate, without another round trip.
    const [head, simulation] = await Promise.allSettled([
      node.getBlock({ blockTag: 'latest' }), node.simulateCalls({ account, calls }),
    ])
    if (head.status === 'rejected' || typeof head.value.number !== 'bigint' || typeof head.value.timestamp !== 'bigint' ||
        Math.abs(Date.now() - Number(head.value.timestamp) * 1000) > maxAge) {
      errors.push(new Error('Missing or stale RPC head.'))
      continue
    }
    const height = head.value.number
    if (height > latest) latest = height
    if (latest - height > skew) {
      errors.push(new Error('RPC behind the read head.'))
      continue
    }
    if (simulation.status === 'rejected') {
      errors.push(simulation.reason)
      continue
    }
    // eth_simulateV1 builds one synthetic child. Its timestamp need not
    // reflect the parent time, so check its height against both real heads.
    const child = simulation.value.block?.number
    if (typeof child !== 'bigint' || child - 1n < latest - skew || child - 1n > height + skew) {
      errors.push(new Error('Cannot confirm the simulation block.'))
      continue
    }
    return simulation.value
  }
  if (errors.length && errors.every(methodNotFound)) return
  throw new Error('Preflight failed. No approval was sent. Please retry later.', { cause: new AggregateError(errors) })
}

// eth_simulateV1 runs consecutive calls against one ephemeral state, so the
// transfer sees the approval without guessing an ERC-20's storage layout.
export async function preflight(client: PublicClient, account: Address, approval: Approval,
  next: Extract<TxStep, { kind: 'call' | 'raw' }>) {
  const operation = next.kind === 'call'
    ? { to: next.call.address, data: encodeFunctionData(next.call), value: next.call.value }
    : { to: next.to, data: next.data, value: next.value }
  const simulation = await simulateFresh(client, account, [{ to: approval.token, data: approveData(approval) }, operation])
  // Only unanimous -32601 permits relying on the ordinary post-approval simulation.
  if (!simulation) return
  // A completed simulation is authoritative, including an on-chain revert.
  const [grant, result] = simulation.results
  if (grant.status !== 'success') throw new Error('Approval simulation failed.')
  checkApproval(grant.data)
  if (result.status !== 'success') {
    throw new Error(`${next.label} failed in simulation. No approval was sent. Check the amount and protocol limits.`)
  }
}
