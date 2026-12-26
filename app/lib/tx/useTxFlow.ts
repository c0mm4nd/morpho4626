import { onlineManager, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { BaseError, erc20Abi, type Abi, type Address, type Hex } from 'viem'
import { useAccount, useConfig } from 'wagmi'
import {
  call, readContract, sendTransaction, simulateContract, switchChain, waitForTransactionReceipt, writeContract,
} from 'wagmi/actions'
import { explorerUrl } from '@/components/data/display'

export type ContractCall = {
  address: Address
  abi: Abi
  functionName: string
  args?: readonly unknown[]
  value?: bigint
}

export type TxStep =
  | { kind: 'approve'; label: string; token: Address; spender: Address; amount: bigint }
  | { kind: 'call'; label: string; call: ContractCall; /** Runs right after a successful receipt, before anything else re-renders. */ onConfirmed?: () => void }
  | { kind: 'raw'; label: string; to: Address; data: Hex; value?: bigint }
  /** Runs arbitrary async work (e.g. typed-data signatures) and may return extra steps to append. */
  | { kind: 'task'; label: string; run: () => Promise<TxStep[] | void>; /** The task asks the wallet for something (e.g. a signature). */ wallet?: boolean }

export type StepStatus = 'idle' | 'pending' | 'skipped' | 'done' | 'error'
export type StepState = { label: string; status: StepStatus; hash?: Hex }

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
  const { address: account, chainId: walletChainId } = useAccount()
  const [steps, setSteps] = useState<StepState[]>([])
  const [running, setRunning] = useState(false)

  const update = (index: number, patch: Partial<StepState>) =>
    setSteps((current) => current.map((step, i) => (i === index ? { ...step, ...patch } : step)))

  const run = useCallback(async (plan: TxStep[], { successMessage }: { successMessage?: string } = {}) => {
    if (!account) {
      toast.error('Connect a wallet first.')
      return false
    }
    // Never start a wallet flow on data that cannot be refreshed.
    if (!onlineManager.isOnline()) {
      toast.error('You are offline. Reconnect and retry.')
      return false
    }
    const queue = [...plan]
    setSteps(queue.map((step) => ({ label: step.label, status: 'idle' })))
    setRunning(true)
    let index = 0
    try {
      // Switch the wallet's chain only right before the first step that talks to the wallet, so checks in
      // leading `task` steps (fresh state, risk limits) run before the wallet sees any request at all.
      let onChain = walletChainId === chainId
      for (; index < queue.length; index++) {
        const step = queue[index]!
        update(index, { status: 'pending' })
        if ((step.kind !== 'task' || step.wallet) && !onChain) {
          await switchChain(config, { chainId })
          onChain = true
        }
        let hash: Hex | undefined
        if (step.kind === 'approve') {
          const allowance = await readContract(config, {
            chainId, address: step.token, abi: erc20Abi, functionName: 'allowance', args: [account, step.spender],
          })
          if (allowance >= step.amount) {
            update(index, { status: 'skipped' })
            continue
          }
          const { request } = await simulateContract(config, {
            chainId, account, address: step.token, abi: erc20Abi, functionName: 'approve', args: [step.spender, step.amount],
          })
          hash = await writeContract(config, request)
        } else if (step.kind === 'call') {
          const { request } = await simulateContract(config, { chainId, account, ...step.call } as Parameters<typeof simulateContract>[1])
          hash = await writeContract(config, request as Parameters<typeof writeContract>[1])
        } else if (step.kind === 'raw') {
          // Simulate the full bundle first so reverts (e.g. vaults that only redeem through a request queue)
          // surface with their reason before the wallet prompt.
          await call(config, { chainId, account, to: step.to, data: step.data, value: step.value })
          hash = await sendTransaction(config, { chainId, account, to: step.to, data: step.data, value: step.value })
        } else {
          const extra = await step.run()
          if (extra?.length) {
            queue.splice(index + 1, 0, ...extra)
            setSteps((current) => [
              ...current.slice(0, index + 1),
              ...extra.map((s) => ({ label: s.label, status: 'idle' as const })),
              ...current.slice(index + 1),
            ])
          }
          update(index, { status: 'done' })
          continue
        }
        update(index, { hash })
        const receipt = await waitForTransactionReceipt(config, { chainId, hash })
        if (receipt.status !== 'success') throw new Error(`${step.label} reverted`)
        if (step.kind === 'call') step.onConfirmed?.()
        const url = explorerUrl(chainId, `tx/${hash}`)
        toast.success(`${step.label} confirmed`, url ? { action: { label: 'View', onClick: () => window.open(url, '_blank') } } : undefined)
        update(index, { status: 'done' })
      }
      if (successMessage) toast.success(successMessage)
      return true
    } catch (error) {
      update(index, { status: 'error' })
      toast.error(errorMessage(error))
      return false
    } finally {
      setRunning(false)
      await queryClient.invalidateQueries()
    }
  }, [account, walletChainId, chainId, config, queryClient])

  return { run, steps, running, reset: () => setSteps([]) }
}
