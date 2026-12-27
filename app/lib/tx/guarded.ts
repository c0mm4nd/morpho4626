import { onlineManager, useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { encodeFunctionData, type PublicClient } from 'viem'
import { healthAccepted } from './health'
import { checkOutcomes, type Outcomes } from './outcomes'
import type { TxStep } from './useTxFlow'

export const quoteLifetime = 30_000
const subscribe = (notify: () => void) => onlineManager.subscribe(notify)
const online = () => onlineManager.isOnline()

export function useLiveQuote<T>(queryKey: readonly unknown[], enabled: boolean, read: () => Promise<T>) {
  const connected = useSyncExternalStore(subscribe, online)
  const query = useQuery({
    queryKey, enabled, queryFn: read, staleTime: quoteLifetime, refetchInterval: 15_000, retry: 1,
  })
  const blocked = !connected || query.isPaused ? 'Offline. Reconnect to refresh.'
    : query.isError ? query.error.message
    : query.isPending ? 'Reading contract state…'
    : query.isStale ? 'Preview expired. Refresh to continue.' : undefined
  return { data: query.data, error: query.error, pending: enabled && query.isPending && !query.isPaused && connected, blocked: enabled ? blocked : undefined, retry: query.refetch }
}

export async function latestBlock(client: PublicClient) {
  const block = await client.getBlock({ blockTag: 'latest' })
  if (Math.abs(Date.now() - Number(block.timestamp) * 1000) > 120_000) throw new Error('RPC block is stale. Check the network and retry.')
  return block.number
}

export type ActionPlan = Outcomes & {
  steps: TxStep[]; error?: string; confirmedAmount?: bigint
  /** Raw collateral units or shares, independent of interest accrual. */
  repayCollateral?: bigint | string
}

function fingerprint(step: TxStep) {
  if (step.kind === 'approve') return [step.token, step.spender, step.amount].join('/')
  if (step.kind === 'repayAll') return [step.kind, step.token, step.spender, step.amount, step.call.address, encodeFunctionData(step.call)].join('/')
  if (step.kind === 'call') return [step.call.address, encodeFunctionData(step.call), step.call.value, step.expectedResult, step.maximumResult].join('/')
  throw new Error('Unsupported plan step')
}

export function checkPlan(preview: ActionPlan, fresh: ActionPlan) {
  if (fresh.error) throw new Error(fresh.error)
  if (!fresh.steps.length || preview.confirmedAmount !== fresh.confirmedAmount ||
    preview.steps.length !== fresh.steps.length || preview.steps.some((step, i) => {
      const updated = fresh.steps[i]!
      // A lower wallet balance or debt may shrink a Max repayment budget. Never
      // change its token, recipient or increase the amount the user confirmed.
      if (preview.repayAll != null && fresh.repayAll != null && step.kind === 'repayAll' &&
          updated.kind === 'repayAll' && updated.amount >= fresh.repayAll && updated.amount <= step.amount) {
        return fingerprint({ ...step, amount: updated.amount }) !== fingerprint(updated)
      }
      return fingerprint(step) !== fingerprint(updated)
    })) {
    throw new Error('Amount or transaction changed. Review the new preview.')
  }
  checkOutcomes(preview, fresh)
}

// The first check precedes even a chain switch. Recheck after simulations, including after
// a possibly slow approval. A post-settlement revoke must work after the position disappears.
export function guardedSteps(preview: ActionPlan, rebuild: () => Promise<ActionPlan>, accepted?: bigint): TxStep[] {
  if (preview.error || !preview.steps.length || (preview.health != null && !healthAccepted(preview.health, accepted))) return []
  const check = async () => {
    if (!online()) throw new Error('Offline. Reconnect and retry.')
    const start = Date.now()
    const fresh = await rebuild()
    checkPlan(preview, fresh)
    if (Date.now() - start > quoteLifetime) throw new Error('State refresh took too long. Review the preview and retry.')
    if (!online()) throw new Error('Offline. Reconnect and retry.')
    return fresh
  }
  return [{
    kind: 'task', label: 'Refresh contract state and limits',
    run: async () => {
      const initial = await check()
      const beforeSign = async () => { await check() }
      return initial.steps.map((step, index): TxStep => {
        if (step.kind === 'call') return { ...step, beforeSign }
        if (step.kind !== 'approve' && step.kind !== 'repayAll') throw new Error('Unexpected step')
        if (!step.amount) return step
        const checkBudget = async () => {
          // The approval is already encoded. Check both bounds again if
          // the wallet balance or the full repayment cost changed.
          const latest = await check()
          const fresh = latest.steps[index]
          if (fresh?.kind !== step.kind || step.amount > fresh.amount || step.amount < (latest.repayAll ?? 0n)) {
            throw new Error('Approval outside the latest repayment budget. Review the new preview.')
          }
          return latest
        }
        if (step.kind === 'approve') return { ...step, beforeSign: async () => { await checkBudget() } }
        return { ...step, beforeSign: async (mode?: 'eoa') => {
          const latest = await checkBudget()
          const confirmed = preview.steps[index]
          if (mode === 'eoa' && (confirmed.kind !== 'repayAll' || confirmed.amount !== step.amount ||
              preview.scaledPrincipal !== latest.scaledPrincipal || preview.repayCollateral !== latest.repayCollateral)) {
            throw Error('Position or repayment budget changed. Review the new preview.')
          }
        } }
      })
    },
  }]
}
