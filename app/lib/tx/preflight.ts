import { createPublicClient, type FallbackTransport, encodeFunctionData, erc20Abi, hexToBigInt, type Address, type Hex, type PublicClient } from 'viem'
import { rpcTimeout } from '../rpcTransport'
import type { TxStep } from './useTxFlow'

export const preflightTimeout = 25_000
export type PreflightProgress = (state: 'switching' | 'slow' | 'done') => void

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

// Milliseconds per block from 100-block RPC samples (2026-12-27). Keep
// Ethereum's 12 s slot for its three-slot head age limit (sample: 12.24 s).
const blockTimes: Record<number, number> = {
  1: 12_000, 10: 2000, 56: 450, 100: 5150, 130: 1000, 137: 1500, 143: 300,
  146: 1240, 196: 1000, 324: 2450, 480: 2000, 988: 700, 999: 980,
  1088: 5310, 1868: 2000, 4217: 540, 4326: 1000, 4663: 130, 5000: 2000,
  5042: 500, 8453: 200, 9745: 1000, 42161: 290, 42220: 1000, 43114: 830,
  57073: 1000, 59144: 5260, 534352: 2000, 747474: 1000,
}

export async function simulateFresh(client: PublicClient, account: Address, calls: { to: Address; data: Hex; value?: bigint }[],
  onProgress?: PreflightProgress) {
  let notified = false
  const slow = setTimeout(() => {
    notified = true
    onProgress?.('slow')
  }, 5_000)
  try {
    return await checkEndpoints(client, account, calls, () => {
      notified = true
      onProgress?.('switching')
    })
  } finally {
    clearTimeout(slow)
    if (notified) onProgress?.('done')
  }
}

async function checkEndpoints(client: PublicClient, account: Address, calls: { to: Address; data: Hex; value?: bigint }[],
  onFirstSwitch: () => void) {
  const interval = blockTimes[client.chain?.id ?? 0] ?? client.chain?.blockTime ?? 1000
  // Allow one Ethereum slot of RPC lag (at least two blocks). This covers
  // request jitter while still rejecting the observed 186–197 s old replays.
  const maxLag = BigInt(Math.max(2, Math.ceil(12_000 / interval)))
  // Also reject a stalled chain even if all endpoints agree on its height.
  const maxAge = Math.max(10_000, 3 * interval)
  // viem's fallback throws only the last error. Use its individual transports
  // (configured with zero retries) so a later -32601 cannot mask an outage.
  const endpoints = client.transport?.type === 'fallback'
    ? (client.transport as PublicClient<FallbackTransport>['transport']).transports
    : [undefined]
  const errors: unknown[] = []
  let latest = 0n
  const end = performance.now() + preflightTimeout
  for (const [index, endpoint] of endpoints.entries()) {
    // Reserve a chance for the last provider even with a custom RPC and
    // three stalled predecessors. Fast failures leave the full next tier.
    const remaining = end - performance.now()
    if (remaining <= 0) {
      errors.push(new Error('RPC preflight timed out.'))
      break
    }
    const reserve = 3_000 * (endpoints.length - index - 1)
    const timeout = Math.min(rpcTimeout(index, endpoints.length), Math.max(1, remaining - reserve))
    if (errors.length === 1) onFirstSwitch()
    const node = endpoint ? createPublicClient({ chain: client.chain, transport: () => endpoint }) : client
    // Follow the read transport's priority. Retain the highest fresh head
    // even when that endpoint cannot simulate, without another round trip.
    // HTTP timeouts can end at the response headers. Bound stalled bodies too,
    // keeping a completed head even when only the simulation times out.
    let timer: ReturnType<typeof setTimeout>
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('RPC preflight timed out.')), timeout)
    })
    const [head, simulation] = await Promise.allSettled([
      Promise.race([node.getBlock({ blockTag: 'latest' }), deadline]),
      Promise.race([node.simulateCalls({ account, calls }), deadline]),
    ]).finally(() => clearTimeout(timer))
    if (head.status === 'rejected' || typeof head.value.number !== 'bigint' || typeof head.value.timestamp !== 'bigint' ||
        Math.abs(Date.now() - Number(head.value.timestamp) * 1000) > maxAge) {
      errors.push(new Error('Missing or stale RPC head.'))
      continue
    }
    const height = head.value.number
    if (height > latest) latest = height
    const minHeight = latest - maxLag
    if (height < minHeight) {
      errors.push(new Error('RPC behind the read head.'))
      continue
    }
    if (simulation.status === 'rejected') {
      errors.push(simulation.reason)
      continue
    }
    // eth_simulateV1 builds one synthetic child. Its parent may be newer
    // than the parallel head read if the simulation reaches the node later.
    const child = simulation.value.block?.number
    if (typeof child !== 'bigint' || child - 1n < minHeight) {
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
  next: Extract<TxStep, { kind: 'call' | 'raw' }>, onProgress?: PreflightProgress) {
  const operation = next.kind === 'call'
    ? { to: next.call.address, data: encodeFunctionData(next.call), value: next.call.value }
    : { to: next.to, data: next.data, value: next.value }
  const simulation = await simulateFresh(client, account, [{ to: approval.token, data: approveData(approval) }, operation], onProgress)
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
