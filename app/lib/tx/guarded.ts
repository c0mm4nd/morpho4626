import { onlineManager, useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { encodeFunctionData, type PublicClient } from 'viem'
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
  return { data: query.data, blocked: enabled ? blocked : undefined, retry: query.refetch }
}

export async function latestBlock(client: PublicClient) {
  const block = await client.getBlock({ blockTag: 'latest' })
  if (Math.abs(Date.now() - Number(block.timestamp) * 1000) > 120_000) throw new Error('RPC block is stale. Check the network and retry.')
  return block.number
}

export type ActionPlan = { steps: TxStep[]; error?: string; health?: bigint; confirmedAmount?: bigint }

function fingerprint(step: TxStep) {
  if (step.kind === 'approve') return [step.token, step.spender, step.amount].join('/')
  if (step.kind === 'call') return [step.call.address, encodeFunctionData(step.call), step.call.value].join('/')
  throw new Error('Unsupported plan step')
}

export function checkPlan(preview: ActionPlan, fresh: ActionPlan) {
  if (fresh.error) throw new Error(fresh.error)
  if (!fresh.steps.length || preview.confirmedAmount !== fresh.confirmedAmount ||
    preview.steps.length !== fresh.steps.length || preview.steps.some((s, i) => fingerprint(s) !== fingerprint(fresh.steps[i]!))) {
    throw new Error('Amount or transaction changed. Review the new preview.')
  }
  if (preview.health != null && (fresh.health == null || fresh.health < preview.health)) {
    throw new Error('Health factor fell below the confirmed preview. Review and retry.')
  }
}

// The first check precedes even a chain switch. Recheck after simulations, including after
// a possibly slow approval. A post-settlement revoke must work after the position disappears.
export function guardedSteps(preview: ActionPlan, rebuild: () => Promise<ActionPlan>): TxStep[] {
  if (preview.error || !preview.steps.length) return []
  const check = async () => {
    if (!online()) throw new Error('Offline. Reconnect and retry.')
    const start = Date.now()
    checkPlan(preview, await rebuild())
    if (Date.now() - start > quoteLifetime) throw new Error('State refresh took too long. Review the preview and retry.')
    if (!online()) throw new Error('Offline. Reconnect and retry.')
  }
  return [{
    kind: 'task', label: 'Refresh contract state and limits',
    run: async () => {
      await check()
      return preview.steps.flatMap((step): TxStep[] => {
        if (step.kind === 'call') return [{ ...step, beforeSign: check }]
        if (step.kind !== 'approve') throw new Error('Unexpected step')
        if (!step.amount) return [{ ...step, exact: true }]
        return [
          { ...step, exact: true, amount: 0n, unlessAllowance: step.amount, label: 'Reset existing allowance', beforeSign: check },
          { ...step, exact: true, beforeSign: check },
        ]
      })
    },
  }]
}
