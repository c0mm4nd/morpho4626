import { z } from 'zod'

const storageKey = 'morpho-console.rpc.v1'

const rpcUrl = z.string().trim().refine((value) => {
  if (!value) return true
  // URL alone repairs inputs like https:/host and normalizes numeric IP aliases.
  if (!/^https?:\/\/[^/\\?#]/i.test(value) || /[\s\\]/.test(value) || !URL.canParse(value)) return false
  const url = new URL(value)
  if (url.username || url.password) return false
  return url.protocol === 'https:' || /^http:\/\/(localhost|127\.0\.0\.1)(?=[:/?#]|$)/i.test(value)
}, 'Use a valid HTTPS URL without credentials. HTTP is allowed only for localhost and 127.0.0.1.')

export type RpcForm = { urls: Record<string, string> }

// Only an unchanged, already stored HTTP address may survive validation.
// It stays editable in Settings but never enters the active transport list.
export function rpcSettings(disabled: Record<string, string>) {
  return z.object({
    urls: z.record(z.string(), z.string().trim()).superRefine((urls, ctx) => {
      for (const [key, value] of Object.entries(urls)) {
        if (disabled[key] === value) continue
        const result = rpcUrl.safeParse(value)
        if (!result.success) ctx.addIssue({ code: 'custom', path: [key], message: result.error.issues[0]!.message })
      }
    }),
  })
}

export function readRpcSettings() {
  const active: Record<string, string> = {}
  const disabled: Record<string, string> = {}
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    for (const [key, raw] of Object.entries(stored)) {
      if (typeof raw !== 'string' || !raw.trim()) continue
      const value = raw.trim()
      if (rpcUrl.safeParse(value).success) active[key] = value
      else if (URL.canParse(value) && new URL(value).protocol === 'http:') disabled[key] = value
    }
  } catch {
    // Unavailable or malformed storage leaves public defaults in place.
  }
  return { active, disabled }
}

export function readRpcUrls() {
  return readRpcSettings().active
}

export function saveRpcUrls(settings: RpcForm) {
  const { disabled } = readRpcSettings()
  const { urls } = rpcSettings(disabled).parse(settings)
  // An explicit blank clears a disabled address. An omitted field keeps it.
  const overrides = Object.fromEntries(Object.entries({ ...disabled, ...urls }).filter(([, value]) => value))
  localStorage.setItem(storageKey, JSON.stringify(overrides))
}
