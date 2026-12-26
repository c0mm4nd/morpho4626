import { useSyncExternalStore } from 'react'

// Cumulative amounts this browser has seen claimed (from confirmed receipts), per chain + account + token.
// Claimed totals only ever grow, so a remembered value can be stale-low but never wrong-high; it survives
// remounts, reloads and other tabs, so a lagging API or a slow on-chain re-read cannot resurrect claimed rewards.
//
// Concurrency: every (chain, account, token) has its own storage item, so tabs writing different tokens never
// touch each other's data; a same-key update is a read-max-write under a Web Lock (when available), and any
// tab that sees a lower stored value than it knows writes the higher one back.
const PREFIX = 'morpho-console:merkl-claimed:'
/** Earlier single-blob format (pre-release builds only): still read and merged, never written. */
const LEGACY = 'morpho-console:merkl-claimed'
const LOCK = 'morpho-console:merkl-claimed'
const listeners = new Set<() => void>()

export const claimKey = (chainId: number, user: string, token: string) => `${chainId}:${user.toLowerCase()}:${token.toLowerCase()}`

type Claims = Record<string, string>

const toBig = (value: string | null | undefined) => {
  try {
    return value ? BigInt(value) : 0n
  } catch {
    return 0n
  }
}

function loadAll(): Claims {
  let out: Claims = {}
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY) ?? '{}') as unknown
    if (legacy && typeof legacy === 'object') out = mergeClaims(out, legacy as Claims)
  } catch { /* malformed legacy blob: ignore */ }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i)
      if (name?.startsWith(PREFIX)) out = mergeClaims(out, { [name.slice(PREFIX.length)]: localStorage.getItem(name) ?? '0' })
    }
  } catch { /* storage unavailable */ }
  return out
}

/** Per-key maximum: merging never lowers a remembered amount, whichever copy is older. */
export function mergeClaims(a: Claims, b: Claims): Claims {
  const out: Claims = { ...a }
  for (const [key, value] of Object.entries(b)) if (toBig(value) > toBig(out[key])) out[key] = value
  return out
}

let cache: Claims | undefined
/** Snapshot for useSyncExternalStore: stable until something changes. */
export function rememberedClaims(): Claims {
  if (!cache) cache = loadAll()
  return cache
}

function writeMax(key: string, amount: bigint) {
  try {
    const stored = toBig(localStorage.getItem(PREFIX + key))
    if (amount > stored) localStorage.setItem(PREFIX + key, amount.toString())
  } catch { /* storage full or disabled: the in-memory copy still holds for this tab */ }
}

export function rememberClaimed(entries: { key: string; amount: bigint }[]) {
  // Memory first (synchronous, so this tab never shows the old amounts), then storage.
  cache = mergeClaims(rememberedClaims(), Object.fromEntries(entries.map(({ key, amount }) => [key, amount.toString()])))
  listeners.forEach((notify) => notify())
  const persist = () => entries.forEach(({ key, amount }) => writeMax(key, amount))
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (locks) void locks.request(LOCK, async () => persist()).catch(persist)
  else persist()
}

// Other tabs' writes arrive as `storage` events: fold them in (max per key); if storage holds less than this
// tab knows (an overwritten value), write the higher one back.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== LEGACY && !event.key.startsWith(PREFIX)) return
    const stored = loadAll()
    cache = mergeClaims(rememberedClaims(), stored)
    const behind = Object.entries(cache).filter(([key, value]) => toBig(value) > toBig(stored[key]))
    if (behind.length) rememberClaimed(behind.map(([key, value]) => ({ key, amount: toBig(value) })))
    else listeners.forEach((notify) => notify())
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
