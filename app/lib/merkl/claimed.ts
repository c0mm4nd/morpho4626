import { useSyncExternalStore } from 'react'

// Cumulative amounts this browser has seen claimed (from confirmed receipts), per chain + account + token.
// Claimed totals only ever grow, so a remembered value can be stale-low but never wrong-high; it survives
// remounts and reloads, so a lagging API or a slow on-chain re-read cannot resurrect claimed rewards.
const STORAGE_KEY = 'morpho-console:merkl-claimed'
const listeners = new Set<() => void>()

export const claimKey = (chainId: number, user: string, token: string) => `${chainId}:${user.toLowerCase()}:${token.toLowerCase()}`

let cache: Record<string, string> | undefined
export function rememberedClaims(): Record<string, string> {
  if (cache) return cache
  try {
    cache = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, string>
  } catch {
    cache = {}
  }
  return cache
}

export function rememberClaimed(entries: { key: string; amount: bigint }[]) {
  const next = { ...rememberedClaims() }
  for (const { key, amount } of entries) {
    const previous = next[key] ? BigInt(next[key]!) : 0n
    if (amount > previous) next[key] = amount.toString()
  }
  cache = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch { /* storage full or disabled: the in-memory copy still holds for this session */ }
  listeners.forEach((notify) => notify())
}

const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

/** Remembered claimed amounts (as a map of claimKey → bigint string). */
export function useRememberedClaims() {
  return useSyncExternalStore(subscribe, rememberedClaims)
}
