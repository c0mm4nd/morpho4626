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

export function methodNotFound(error: unknown) {
  const missing = (e: unknown) => !!e && typeof e === 'object' && 'code' in e && e.code === -32601
  if (missing(error) || (error instanceof BaseError && error.walk(missing))) return true

  // viem can synthesize "method not supported" from other codes. Match only
  // the provider's message, never wrapper text or the echoed request body.
  const rpc = error instanceof BaseError ? error.walk() : error
  if (!rpc || typeof rpc !== 'object' || !('message' in rpc) || typeof rpc.message !== 'string') return false
  const message = rpc.message.trim().replace(/["'`]/g, '')
  return /^(?:the )?(?:method |method eth_simulateV1 |eth_simulateV1 )(?:does not exist|(?:is )?not (?:found|supported))\b/i.test(message)
    || /^(?:unknown|unsupported) (?:rpc )?method\b/i.test(message)
}

// eth_simulateV1 runs consecutive calls against one ephemeral state, so the
// transfer sees the approval without guessing an ERC-20's storage layout.
export async function preflight(client: PublicClient, account: Address, approval: Approval,
  next: Extract<TxStep, { kind: 'call' | 'raw' }>) {
  const operation = next.kind === 'call'
    ? { to: next.call.address, data: encodeFunctionData(next.call), value: next.call.value }
    : { to: next.to, data: next.data, value: next.value }
  let simulation
  try {
    simulation = await client.simulateCalls({
      account, calls: [{ to: approval.token, data: approveData(approval) }, operation],
    })
  } catch (error) {
    // The ordinary simulation after approval remains mandatory on this path.
    if (methodNotFound(error)) return
    throw new Error('Preflight failed. No approval was sent. Please retry later.', { cause: error })
  }
  const [grant, result] = simulation.results
  if (grant.status !== 'success') throw new Error('Approval simulation failed.')
  checkApproval(grant.data)
  if (result.status !== 'success') {
    throw new Error(`${next.label} failed in simulation. No approval was sent. Check the amount and protocol limits.`)
  }
}
