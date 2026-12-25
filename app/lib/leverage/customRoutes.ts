import { isAddress } from 'viem'
import { type SupportedLitePsmRouteConfig } from './depositFunding'
import { stringifyForDisplay } from './utils'

const CUSTOM_LITE_PSM_ROUTES_STORAGE_KEY = 'morpho4626.custom-lite-psm-routes.v1'

export function loadCustomLitePsmRoutes(): SupportedLitePsmRouteConfig[] {
  if (typeof window === 'undefined') return []

  try {
    const rawValue = window.localStorage.getItem(CUSTOM_LITE_PSM_ROUTES_STORAGE_KEY)
    if (!rawValue) return []

    const parsed = JSON.parse(rawValue)
    if (!Array.isArray(parsed)) return []

    return parsed.flatMap((value) => normalizeCustomLitePsmRoute(value))
  } catch {
    return []
  }
}

export function persistCustomLitePsmRoutes(routes: SupportedLitePsmRouteConfig[]) {
  if (typeof window === 'undefined') return

  try {
    window.localStorage.setItem(CUSTOM_LITE_PSM_ROUTES_STORAGE_KEY, stringifyForDisplay(routes))
  } catch {
    // Ignore persistence failures and keep the in-memory config.
  }
}

export function normalizeCustomLitePsmRoute(value: unknown): SupportedLitePsmRouteConfig[] {
  if (typeof value !== 'object' || value == null) return []

  const candidate = value as {
    chainId?: unknown
    loanToken?: unknown
    vaultAsset?: unknown
    wrapper?: unknown
  }
  const normalizedChainId =
    typeof candidate.chainId === 'number'
      ? candidate.chainId
      : typeof candidate.chainId === 'string'
        ? Number.parseInt(candidate.chainId, 10)
        : NaN

  if (!Number.isInteger(normalizedChainId) || normalizedChainId <= 0) return []
  if (typeof candidate.loanToken !== 'string' || !isAddress(candidate.loanToken)) return []
  if (typeof candidate.vaultAsset !== 'string' || !isAddress(candidate.vaultAsset)) return []
  if (typeof candidate.wrapper !== 'string' || !isAddress(candidate.wrapper)) return []

  return [
    {
      chainId: normalizedChainId,
      loanToken: candidate.loanToken,
      vaultAsset: candidate.vaultAsset,
      wrapper: candidate.wrapper,
    },
  ]
}

export function buildCustomLitePsmRouteKey(route: SupportedLitePsmRouteConfig) {
  return `${route.chainId}:${route.loanToken.toLowerCase()}:${route.vaultAsset.toLowerCase()}:${route.wrapper.toLowerCase()}`
}

export function upsertCustomLitePsmRoute(
  routes: SupportedLitePsmRouteConfig[],
  nextRoute: SupportedLitePsmRouteConfig,
): SupportedLitePsmRouteConfig[] {
  const nextKey = `${nextRoute.chainId}:${nextRoute.loanToken.toLowerCase()}:${nextRoute.vaultAsset.toLowerCase()}`
  const filtered = routes.filter(
    (route) => `${route.chainId}:${route.loanToken.toLowerCase()}:${route.vaultAsset.toLowerCase()}` !== nextKey,
  )

  return [...filtered, nextRoute].sort((left, right) => {
    if (left.chainId !== right.chainId) return left.chainId - right.chainId
    const leftKey = `${left.loanToken.toLowerCase()}:${left.vaultAsset.toLowerCase()}:${left.wrapper.toLowerCase()}`
    const rightKey = `${right.loanToken.toLowerCase()}:${right.vaultAsset.toLowerCase()}:${right.wrapper.toLowerCase()}`
    return leftKey.localeCompare(rightKey)
  })
}

export function formatLitePsmRouteConfig(route: SupportedLitePsmRouteConfig) {
  return `chain ${route.chainId}: ${route.loanToken} -> ${route.vaultAsset} via ${route.wrapper}`
}
