import { encodeFunctionData, erc20Abi, isHash, maxUint256, toHex, type Address, type Hex, type PublicClient } from 'viem'
import { permissionRead, withPermission } from '../leverage/permissions'
import { checkApproval, simulateFresh, type PreflightProgress } from './preflight'
import type { ContractCall, TxStep } from './useTxFlow'

const providers = new WeakSet<object>()
const incidents = new Set<string>()
const key = (id: string) => 'atomic-failure:' + id

export function disableAtomic(provider: unknown, walletId?: string) {
  if (provider && typeof provider === 'object') providers.add(provider)
  if (!walletId) return
  incidents.add(walletId)
  try { sessionStorage.setItem(key(walletId), String(Date.now())) } catch { /* in-memory fallback */ }
}

export function atomicDisabled(walletId?: string, provider?: unknown) {
  if (providers.has(provider as object)) return true
  if (!walletId) return false
  if (incidents.has(walletId)) return true
  try { return !!sessionStorage.getItem(key(walletId)) } catch { return false }
}

export type Provider = { request: (args: { method: string; params: unknown[] }) => Promise<unknown> }

export function supportsAtomic(result: unknown, chainId: number) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false
  const entries = result as Record<string, { atomic?: { status?: unknown } }>
  // EIP-5792 reserves 0x0 for global capabilities. "ready" requires an upgrade.
  const local = entries[toHex(chainId)]
  const atomic = local && Object.hasOwn(local, 'atomic') ? local.atomic : entries['0x0']?.atomic
  return atomic?.status === 'supported'
}

export async function atomicWallet(provider: unknown, account: Address, chainId: number, walletId?: string) {
  if (atomicDisabled(walletId, provider)) return false
  try {
    const result = await (provider as Provider).request({ method: 'wallet_getCapabilities', params: [account, [toHex(chainId)]] })
    return supportsAtomic(result, chainId)
  } catch {
    return false
  }
}

export function batchRequest(from: Address, chainId: number, calls: ContractCall[]) {
  return {
    method: 'wallet_sendCalls',
    params: [{
      version: '2.0.0', chainId: toHex(chainId), from, atomicRequired: true,
      calls: calls.map(call => ({ to: call.address, data: encodeFunctionData(call), value: toHex(call.value ?? 0n) })),
    }],
  } as const
}

class BatchReverted extends Error {}
export class UnverifiedBatch extends Error {}
export const batchWarning = 'Wallet batch unverified. Atomic execution disabled for this wallet this session. Check the position and revoke outstanding approvals before retrying.'

export async function waitBatch(provider: Provider, result: unknown, report: (hash: Hex) => void, chainId = 1) {
  const id = (result as { id?: string })?.id
  if (!id || typeof id !== 'string') throw Error('Wallet returned no batch ID. Check wallet activity before retrying.')
  for (let n = 0; n < 180; n++) {
    const status = await provider.request({ method: 'wallet_getCallsStatus', params: [id] }) as {
      id: string; receipts?: { transactionHash: Hex; status?: string }[]; status: number; atomic: boolean; chainId: string
    }
    if (status?.id !== id || status.chainId !== toHex(chainId) || !Number.isInteger(status.status)) throw Error('Unexpected batch status.')
    if (status.atomic !== false && status.status >= 100 && status.status < 200) {
      await new Promise(resolve => setTimeout(resolve, 2000))
      continue
    }
    const hash = status.receipts?.[0]?.transactionHash
    if (hash && isHash(hash)) report(hash)
    if (!hash || !isHash(hash) || status.receipts?.length !== 1 || status.atomic !== true || status.status !== 200) {
      if (status.atomic === true && status.status === 500 && status.receipts?.length === 1 &&
          status.receipts[0].status === '0x0' && hash && isHash(hash)) {
        throw new BatchReverted('Atomic batch failed. Check the receipt.')
      }
      throw Error(`Atomic batch failed or unverified (${status.status}). Check wallet activity${hash ? ' · ' + hash : ''}.`)
    }
    return hash
  }
  throw Error(`Batch ${id} still pending. Check wallet activity before retrying.`)
}

export async function sendBatch(provider: Provider, request: ReturnType<typeof batchRequest>, report: (hash: Hex) => void, walletId?: string) {
  if (atomicDisabled(walletId, provider)) throw Error(batchWarning)
  let submitted = false
  try {
    const result = await provider.request({ method: request.method, params: [...request.params] })
    submitted = true
    return await waitBatch(provider, result, report, Number(request.params[0].chainId))
  } catch (cause) {
    if (cause instanceof BatchReverted || (!submitted && (cause as { code?: number })?.code === 4001)) throw cause
    disableAtomic(provider, walletId)
    throw new UnverifiedBatch(batchWarning, { cause })
  }
}

export type Repayment = Extract<TxStep, { kind: 'repayAll' }>

// Keep the budget and the protocol-specific Max call together until we know
// which wallet will sign. A normal reusable approval cannot enforce this cap.
export function batchRepayment(steps: TxStep[]): [Repayment] {
  const [grant, pay, revoke] = steps
  if (steps.length !== 3 || grant.kind !== 'approve' || pay.kind !== 'call' || revoke.kind !== 'approve' ||
      revoke.amount !== 0n || revoke.token !== grant.token || revoke.spender !== grant.spender) throw Error('Invalid repayment plan.')
  return [{ ...pay, kind: 'repayAll', amount: grant.amount, token: grant.token, spender: grant.spender }]
}

export function repaymentVerifier(client: PublicClient, { checkDebt, settle }: Repayment): Extract<TxStep, { kind: 'call' }>['verify'] {
  if (!checkDebt) return
  return async receipt => {
    await checkDebt(client, receipt.blockNumber)
    return settle?.(receipt) ?? 'Debt fully repaid.'
  }
}

function eoaRepayment(client: PublicClient, user: Address, step: Repayment): TxStep[] {
  const { token, spender, amount, beforeSign, call, label, settle } = step
  if (!beforeSign || amount <= 0n || amount >= maxUint256) throw Error('Missing position check or finite repayment budget.')
  const grant = { kind: 'approve' as const, token, spender }
  return [
    { ...grant, amount: 0n, label: 'Reset repayment allowance', fresh: true, beforeSign },
    { ...grant, amount, label: 'Approve exact repayment budget', fresh: true, beforeSign },
    { kind: 'call', label, call, settle,
      beforeSign: async () => {
        // Read again after simulation and the position refresh, just before the wallet prompt.
        await beforeSign()
        const current = await client.readContract({ address: token, abi: erc20Abi, functionName: 'allowance',
          args: [user, spender], account: user, blockTag: 'latest' })
        if (current !== amount) throw Error('Repayment allowance changed. Review the approval before retrying.')
      },
      verify: repaymentVerifier(client, step),
    },
    { ...grant, amount: 0n, label: 'Revoke remaining allowance' },
  ]
}

export async function sendRepayment(client: PublicClient, provider: Provider, walletId: string, user: Address, chainId: number,
  step: Repayment, checkWallet: () => void, report: (hash: Hex) => void, onProgress?: PreflightProgress) {
  if (!await atomicWallet(provider, user, chainId, walletId)) {
    if (await client.getCode({ address: user })) throw Error('Contract wallets need atomic calls for Max repayment.')
    return eoaRepayment(client, user, step)
  }
  const grant = { kind: 'allowance' as const, token: step.token, spender: step.spender, amount: step.amount }
  const calls = withPermission(grant, undefined, step.call)
  const request = batchRequest(user, chainId, calls)
  const read: ContractCall = permissionRead(user, grant)
  const simulation = await simulateFresh(client, user, [
    ...request.params[0].calls.map(({ to, data }) => ({ to, data })),
    { to: grant.token, data: encodeFunctionData(read) },
  ], onProgress)
  if (!simulation) throw Error('Atomic repayment requires eth_simulateV1.')
  const { results } = simulation
  if (results.length !== calls.length + 1 || results.some(r => r.status !== 'success') || BigInt(results.at(-1)!.data!) !== 0n) {
    throw Error('Atomic repayment or allowance cleanup failed in simulation.')
  }
  calls.forEach((call, i) => { if (call.functionName === 'approve') checkApproval(results[i].data) })
  await step.beforeSign?.()
  checkWallet()
  return sendBatch(provider, request, report, walletId)
}

// A repeated supply can use the same token/spender twice. One failed RPC
// must not suppress the other revocations or be treated as a zero allowance.
export async function outstanding<T extends { token: Address; spender: Address }>(grants: T[], read: (grant: T) => Promise<bigint>) {
  const unique = new Map(grants.map(g => [`${g.token}/${g.spender}`.toLowerCase(), g]))
  const rows = await Promise.all([...unique.values()].map(async grant => ({
    ...grant, remaining: await read(grant).catch(() => undefined),
  })))
  return rows.filter(row => row.remaining !== 0n)
}
