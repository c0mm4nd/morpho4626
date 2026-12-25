import { z } from 'zod'

const storageKey = 'morpho-console.rpc.v1'

export const rpcSettings = z.object({
  urls: z.record(z.string(), z.string().trim().refine((value) => {
    if (!value) return true
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
  }, 'Use an HTTP or HTTPS URL without embedded credentials.')),
})

export function readRpcUrls(): Record<string, string> {
  try {
    const urls = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    return rpcSettings.parse({ urls }).urls
  } catch {
    return {}
  }
}

export function saveRpcUrls(settings: z.infer<typeof rpcSettings>) {
  const { urls } = rpcSettings.parse(settings)
  const overrides = Object.fromEntries(Object.entries(urls).filter(([, value]) => value))
  localStorage.setItem(storageKey, JSON.stringify(overrides))
}
