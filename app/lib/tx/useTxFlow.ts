import { isReadOnlyChain } from '@/lib/chains'
import { onlineManager, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { BaseError, erc20Abi, type Abi, type Address, type Hex, type PublicClient, type TransactionReceipt } from 'viem'
import { useAccount, useConfig } from 'wagmi'
import {
  call, getAccount, getPublicClient, readContract, sendTransaction, simulateContract, switchChain, writeContract,
} from 'wagmi/actions'
import { explorerUrl } from '@/components/data/display'
import { canRevoke, checkRegistry, knownSpender, registryFor } from './spender'
import { approveData, checkApproval, preflight, type PreflightProgress } from './preflight'
import { batchWarning, disableAtomic, outstanding, repaymentVerifier, sendRepayment, UnverifiedBatch, type Provider } from './atomic'
import type { Permission } from '../leverage/execution'
import { transfers, type Settlement } from './settlement'

export type ContractCall = {
  address: Address
  abi: Abi
  functionName: string
  args?: readonly unknown[]
  value?: bigint
}

export type TxStep =
  | { kind: 'approve'; label: string; token: Address; spender: Address; amount: bigint; fresh?: boolean; standalone?: boolean; recoverReused?: boolean; beforeSign?: (current?: bigint) => Promise<void> }
  | { kind: 'call'; label: string; call: ContractCall; settle?: Settlement; verify?: (receipt: TransactionReceipt) => Promise<string>; expectedResult?: bigint; maximumResult?: bigint; beforeSign?: () => Promise<void>; /** Runs right after a successful receipt, before anything else re-renders. */ onConfirmed?: () => void }
  | { kind: 'repayAll'; label: string; token: Address; spender: Address; amount: bigint; call: ContractCall; settle?: Settlement; beforeSign?: () => Promise<void>; checkDebt?: (client: PublicClient, block: bigint) => Promise<void> }
  | { kind: 'atomic'; permissions: Permission[]; label: string; send: (checkWallet: () => void, report: (hash: Hex) => void) => Promise<Hex>; verify: (receipt: TransactionReceipt) => Promise<string> }
  | { kind: 'raw'; label: string; to: Address; data: Hex; value?: bigint; beforeSign?: () => Promise<void> }
  /** Runs arbitrary async work (e.g. typed-data signatures) and may return extra steps to append. */
  | { kind: 'task'; label: string; run: () => Promise<TxStep[] | void>; /** The task asks the wallet for something (e.g. a signature). */ wallet?: boolean }

export type StepStatus = 'idle' | 'pending' | 'skipped' | 'done' | 'error'
export type StepState = { label: string; status: StepStatus; hash?: Hex; revoke?: () => void }
type Approval = { remaining?: bigint; account: Address; chainId: number; token: Address; spender: Address }

function approvalKey(a: Approval) {
  return [a.chainId, a.account, a.token, a.spender].join('/').toLowerCase()
}

export function errorMessage(error: unknown) {
  if (error instanceof BaseError) return error.shortMessage || error.message
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * Executes a sequence of wallet steps: chain switch, allowance-aware approvals, simulated contract calls
 * and raw bundle transactions. Every write waits for its receipt before the next step starts.
 */
export function useTxFlow(chainId: number) {
  const config = useConfig()
  const queryClient = useQueryClient()
  const { address: account, chainId: walletChainId, connector } = useAccount()
  const [steps, setSteps] = useState<StepState[]>([])
  const [recovery, setRecovery] = useState<Approval[]>([])
  const [running, setRunning] = useState(false)

  const update = (index: number, patch: Partial<StepState>) =>
    setSteps((current) => current.map((step, i) => (i === index ? { ...step, ...patch } : step)))

  const run = useCallback(async (plan: TxStep[], { successMessage }: { successMessage?: string } = {}) => {
    const queue = [...plan]
    if (isReadOnlyChain(chainId)) {
      // A single, independent ERC-20 revoke is the only permitted write.
      const step = queue[0]
      if (queue.length !== 1 || step?.kind !== 'approve' || !step.standalone ||
          step.amount !== 0n || step.fresh || step.beforeSign) {
        toast.error('This network is read-only.')
        return false
      }
      queue[0] = { kind: 'approve', label: step.label, token: step.token, spender: step.spender, amount: 0n, standalone: true }
    }
    if (!account) {
      toast.error('Connect a wallet first.')
      return false
    }
    const first = queue[0]
    if (first?.kind === 'approve' && first.standalone) {
      const target = { chainId, token: first.token, spender: first.spender }
      if (!canRevoke(queryClient, target)) {
        toast.error('Cannot verify the spender for this token on this network.')
        return false
      }
    }
    // Never start a wallet flow on data that cannot be refreshed.
    if (!onlineManager.isOnline()) {
      toast.error('You are offline. Reconnect and retry.')
      return false
    }
    const checkWallet = () => {
      const wallet = getAccount(config)
      if (!onlineManager.isOnline() || wallet.connector?.uid !== connector?.uid || wallet.address !== account || wallet.chainId !== chainId) {
        throw new Error('Wallet or network changed. Reconnect and review the preview.')
      }
    }
    // A reused grant belongs to cleanup only after the operation succeeds.
    // A newly mined grant is recoverable even if signing or execution fails.
    const pendingGrants = new Map<string, Approval>()
    const recoverable = new Map<string, Approval>()
    const clearRecovery = (step: Extract<TxStep, { kind: 'approve' }>) => {
      const key = approvalKey({ account, chainId, token: step.token, spender: step.spender })
      pendingGrants.delete(key)
      recoverable.delete(key)
      setRecovery(current => current.filter(a => approvalKey(a) !== key))
    }
    const verifySpender = async ({ token, spender }: Pick<Approval, 'token' | 'spender'>) => {
      const target = { chainId, token, spender }
      const registry = registryFor(queryClient, target)
      const verified = registry
        ? await checkRegistry(getPublicClient(config, { chainId })!, registry, target, account)
        : knownSpender(queryClient, target)
      if (!verified) throw Error('Cannot verify the spender for this token on this network.')
    }
    const allowanceOf = (a: Approval) => readContract(config, {
      chainId: a.chainId, account: a.account, address: a.token, abi: erc20Abi, functionName: 'allowance', args: [a.account, a.spender],
    })
    setSteps(queue.map((step) => ({ label: step.label, status: 'idle' })))
    setRunning(true)
    let index = 0
    const insertNext = (extra: TxStep[]) => {
      queue.splice(index + 1, 0, ...extra)
      setSteps(current => [
        ...current.slice(0, index + 1),
        ...extra.map(s => ({ label: s.label, status: 'idle' as const })),
        ...current.slice(index + 1),
      ])
    }
    let batchSent = false
    const recoverBatch = async (step: Extract<TxStep, { kind: 'atomic' | 'repayAll' }>) => {
      disableAtomic(undefined, connector?.id)
      const permissions = step.kind === 'atomic' ? step.permissions : [step]
      const approvals = permissions.map(({ token, spender }) => ({ account, chainId, token, spender }))
      const remaining = await outstanding(approvals, allowanceOf)
      const keys = new Set(approvals.map(approvalKey))
      setRecovery(current => [...current.filter(a => !keys.has(approvalKey(a))), ...remaining])
    }
    let settled = false
    let verificationFailed = false
    try {
      // Switch the wallet's chain only right before the first step that talks to the wallet, so checks in
      // leading `task` steps (fresh state, risk limits) run before the wallet sees any request at all.
      let onChain = walletChainId === chainId
      for (; index < queue.length; index++) {
        let step = queue[index]!
        update(index, { status: 'pending' })
        if ((step.kind !== 'task' || step.wallet) && !onChain) {
          await switchChain(config, { chainId })
          onChain = true
        }
        const onProgress: PreflightProgress = (state) => update(index, {
          label: state === 'slow' ? '节点较慢，正在等待，尚未发送授权'
            : state === 'switching' ? '正在切换节点复核交易，尚未发送授权' : step.label,
        })
        let hash: Hex | undefined
        if (step.kind === 'approve') {
          const approval = { account, chainId, token: step.token, spender: step.spender }
          const allowance = await allowanceOf(approval)
          if (typeof allowance !== 'bigint' || allowance < 0n) throw Error('Unable to verify allowance.')
          if (step.fresh && step.amount > 0n && allowance !== 0n) {
            throw Error('Repayment allowance changed after reset. Review the approval before retrying.')
          }
          if (!step.fresh && allowance === step.amount) {
            if (allowance === 0n) clearRecovery(step)
            else {
              pendingGrants.set(approvalKey(approval), approval)
              if (step.recoverReused) recoverable.set(approvalKey(approval), approval)
            }
            update(index, { status: 'skipped' })
            continue
          }
          // Apply the USDT-compatible zero-first rule to every nonzero replacement.
          // This also covers unlisted tokens and custom vaults without symbol matching.
          if (allowance > 0n && step.amount > 0n) {
            insertNext([step])
            step = { ...step, amount: 0n, label: 'Reset existing allowance' }
            update(index, { label: step.label })
          }
          const next = queue[index + 1]
          if (step.amount && next && (next.kind === 'call' || next.kind === 'raw')) {
            await preflight(getPublicClient(config, { chainId })!, account, step, next, onProgress)
          }
          const data = approveData(step)
          const result = await call(config, { chainId, account, to: step.token, data })
          checkApproval(result.data)
          await step.beforeSign?.(allowance)
          if (step.amount === 0n) await verifySpender(approval)
          checkWallet()
          hash = await sendTransaction(config, { chainId, account, to: step.token, data })
        } else if (step.kind === 'call') {
          const { beforeSign } = step
          const { request, result } = await simulateContract(config, { chainId, account, ...step.call } as Parameters<typeof simulateContract>[1])
            .catch(async error => {
              // A stale price can already revert the simulation. Surface the
              // actionable quote error instead of an opaque revert selector.
              await beforeSign?.()
              throw error
            })
          if (step.expectedResult != null && result !== step.expectedResult) throw new Error('Simulated amount differs from your input. Review the new preview.')
          if (step.maximumResult != null && (typeof result !== 'bigint' || result <= 0n || result > step.maximumResult)) {
            throw new Error('Simulated amount outside the requested limit.')
          }
          if (beforeSign) {
            await beforeSign()
            checkWallet()
          }
          hash = await writeContract(config, request as Parameters<typeof writeContract>[1])
        } else if (step.kind === 'atomic' || step.kind === 'repayAll') {
          // Atomic plans can reset and clear ERC-20 allowances inside the batch.
          const grants = step.kind === 'repayAll' ? [step] : step.permissions.filter(p => p.kind === 'allowance')
          await Promise.all(grants.map(verifySpender))
          checkWallet()
          const report = (hash: Hex) => update(index, { hash })
          const result = step.kind === 'atomic' ? await step.send(checkWallet, report)
            : await sendRepayment(getPublicClient(config, { chainId })!, await connector!.getProvider() as Provider,
              connector!.id, account, chainId, step, checkWallet, report, onProgress)
          if (Array.isArray(result)) {
            insertNext(result)
            update(index, { label: 'Prepare separate repayment transactions', status: 'done' })
            continue
          }
          hash = result
          batchSent = true
        } else if (step.kind === 'raw') {
          // Simulate the full bundle first so reverts (e.g. vaults that only redeem through a request queue)
          // surface with their reason before the wallet prompt.
          await call(config, { chainId, account, to: step.to, data: step.data, value: step.value })
          await step.beforeSign?.()
          checkWallet()
          hash = await sendTransaction(config, { chainId, account, to: step.to, data: step.data, value: step.value })
        } else {
          const extra = await step.run()
          if (extra?.length) insertNext(extra)
          update(index, { status: 'done' })
          continue
        }
        update(index, { hash })
        // wagmi replays a reverted transaction and can throw a nonce error instead of returning the receipt.
        const receipt = await getPublicClient(config, { chainId })!.waitForTransactionReceipt({ hash, timeout: 0 })
        if (receipt.transactionHash !== hash) {
          hash = receipt.transactionHash
          update(index, { hash })
        }
        if (receipt.status !== 'success') {
          batchSent = false
          update(index, { label: `${step.label} (reverted)` })
          throw new Error(`Transaction reverted. Transaction hash ${hash}`)
        }
        if (step.kind === 'approve') {
          const { standalone, amount, token, spender } = step
          const approval = { account, chainId, token, spender }
          if (amount > 0n) {
            pendingGrants.set(approvalKey(approval), approval)
            recoverable.set(approvalKey(approval), approval)
          }
          const actual = await allowanceOf(approval).catch(error => {
            if (!standalone || amount !== 0n) throw error
            toast.warning('Revoke confirmed. Unable to verify the new allowance.')
            return undefined
          })
          if (actual != null && actual !== amount) throw new Error('Allowance did not update as requested')
          if (amount === 0n) clearRecovery(step)
        } else if (pendingGrants.size) {
          // Reuse explicit repayment revokes. Every other grant gets the same
          // post-receipt allowance read and a wallet prompt only for a remainder.
          const cleanup: TxStep[] = []
          for (const [key, grant] of pendingGrants) {
            recoverable.set(key, grant)
            const scheduled = queue.slice(index + 1).some(s => s.kind === 'approve' && s.amount === 0n &&
              approvalKey({ account, chainId, token: s.token, spender: s.spender }) === key)
            if (!scheduled) cleanup.push({
              kind: 'approve', label: 'Revoke remaining allowance', token: grant.token, spender: grant.spender, amount: 0n,
            })
          }
          pendingGrants.clear()
          if (cleanup.length) insertNext(cleanup)
        }
        if (step.kind === 'repayAll') {
          const remaining = await allowanceOf({ account, chainId, token: step.token, spender: step.spender })
          const paid = transfers(receipt, step.token, account)
          if (remaining || !paid || paid > step.amount) {
            throw new UnverifiedBatch(batchWarning)
          }
          batchSent = false
        }
        if (step.kind === 'call') step.onConfirmed?.()
        const url = explorerUrl(chainId, `tx/${hash}`)
        const verify = step.kind === 'repayAll' ? repaymentVerifier(getPublicClient(config, { chainId })!, step)
          : step.kind === 'call' || step.kind === 'atomic' ? step.verify : undefined
        if (verify) {
          settled = true
          try {
            const label = await verify(receipt)
            batchSent = false
            update(index, { label })
            toast.success(label)
          } catch (error) {
            if (step.kind === 'atomic') {
              batchSent = false
              await recoverBatch(step)
            }
            const label = `Mined, verification failed. ${errorMessage(error)}` + (step.kind === 'atomic' ? ' ' + batchWarning : '')
            verificationFailed = true
            update(index, { label, status: 'error' })
            toast.warning(label)
            // The operation was mined. Still read and clear the exact grant.
            continue
          }
        } else if ((step.kind === 'call' || step.kind === 'repayAll') && step.settle) {
          settled = true
          // A missing log must never prevent a subsequent allowance cleanup.
          let result
          try { result = step.settle(receipt) } catch { /* report unverified execution */ }
          const label = result ?? 'Confirmed. Amount unavailable, check the receipt.'
          update(index, { label })
          if (result) toast.success(result)
          else toast.warning(label)
        } else toast.success(`${step.label} confirmed`, url ? { action: { label: 'View', onClick: () => window.open(url, '_blank') } } : undefined)
        update(index, { status: 'done' })
      }
      // A retry can skip the approval and consume the entire previous grant.
      // Keep unknown balances recoverable if an RPC read fails after settlement.
      if (recovery.length) {
        const cleared = new Set<string>()
        await Promise.all(recovery.map(async a => {
          if (await allowanceOf(a).catch(() => undefined) === 0n) cleared.add(approvalKey(a))
        }))
        setRecovery(current => current.filter(a => !cleared.has(approvalKey(a))))
      }
      if (verificationFailed) return false
      if (successMessage && !settled) toast.success(successMessage)
      return true
    } catch (error) {
      const step = queue[index]
      if ((error instanceof UnverifiedBatch || batchSent) && (step?.kind === 'atomic' || step?.kind === 'repayAll')) {
        update(index, { label: batchWarning })
        await recoverBatch(step)
      }
      update(index, { status: 'error' })
      if (recoverable.size) {
        setRecovery(current => [...current.filter(a => !recoverable.has(approvalKey(a))), ...recoverable.values()])
      }
      toast.error(errorMessage(error))
      return false
    } finally {
      setRunning(false)
      await queryClient.invalidateQueries()
    }
  }, [account, connector, walletChainId, chainId, config, queryClient, recovery])

  const cleanup: StepState[] = running ? [] : recovery
    .filter(a => a.account === account && a.chainId === chainId)
    .map(approval => {
      const { token, spender, remaining } = approval
      const verified = canRevoke(queryClient, approval)
      const balance = remaining == null ? 'Approval may remain after failure.' : `Outstanding approval (${remaining} base units).`
      return {
        status: 'error',
        label: `${balance} Token ${token} → spender ${spender}` + (verified ? '' : ' · Cannot verify spender.'),
        revoke: verified ? () => run([{ kind: 'approve', label: 'Clear approval', token, spender, amount: 0n, standalone: true }]) : undefined,
      }
    })
  return { run, steps: [...steps, ...cleanup], running, reset: () => setSteps([]) }
}
