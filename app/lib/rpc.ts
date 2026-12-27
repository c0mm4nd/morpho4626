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

export const rpcSettings = z.object({ urls: z.record(z.string(), rpcUrl) })

function overrides(urls: Record<string, string>) {
  return Object.fromEntries(Object.entries(urls).filter(([, value]) => value))
}

export function readRpcUrls(): Record<string, string> {
  try {
    // Ignore invalid legacy overrides without dropping unrelated custom RPCs.
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    return overrides(z.record(z.string(), rpcUrl.catch('')).parse(stored))
  } catch {
    return {}
  }
}

export function saveRpcUrls(settings: z.infer<typeof rpcSettings>) {
  const { urls } = rpcSettings.parse(settings)
  localStorage.setItem(storageKey, JSON.stringify(overrides(urls)))
}
