import { useSyncExternalStore } from 'react'

// Cumulative amounts this browser has seen claimed (from confirmed receipts), per chain + account + token.
// Claimed totals only ever grow, so a remembered value can be stale-low but never wrong-high; it survives
// remounts, reloads and other tabs, so a lagging API or a slow on-chain re-read cannot resurrect claimed rewards.
const STORAGE_KEY = 'morpho-console:merkl-claimed'
const listeners = new Set<() => void>()

export const claimKey = (chainId: number, user: string, token: string) => `${chainId}:${user.toLowerCase()}:${token.toLowerCase()}`

type Claims = Record<string, string>

function load(): Claims {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Claims) : {}
  } catch {
    return {}
  }
}

/** Per-key maximum: merging never lowers a remembered amount, whichever copy is older. */
export function mergeClaims(a: Claims, b: Claims): Claims {
  const out: Claims = { ...a }
  for (const [key, value] of Object.entries(b)) {
    try {
      if (!out[key] || BigInt(value) > BigInt(out[key]!)) out[key] = value
    } catch { /* ignore malformed entries */ }
  }
  return out
}

let cache: Claims | undefined
/** Snapshot for useSyncExternalStore: stable until something changes. */
export function rememberedClaims(): Claims {
  if (!cache) cache = load()
  return cache
}

export function rememberClaimed(entries: { key: string; amount: bigint }[]) {
  // Re-read storage first: another tab may have written since this tab last looked.
  const additions: Claims = Object.fromEntries(entries.map(({ key, amount }) => [key, amount.toString()]))
  const next = mergeClaims(mergeClaims(load(), rememberedClaims()), additions)
  cache = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch { /* storage full or disabled: the in-memory copy still holds for this tab */ }
  listeners.forEach((notify) => notify())
}

// Other tabs' writes arrive as `storage` events: fold them in (max per key) and re-render.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return
    cache = mergeClaims(rememberedClaims(), load())
    listeners.forEach((notify) => notify())
  })
}

const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

/** Remembered claimed amounts (claimKey → decimal string). */
export function useRememberedClaims() {
  return useSyncExternalStore(subscribe, rememberedClaims)
}
