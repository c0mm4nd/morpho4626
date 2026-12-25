import { afterEach, describe, expect, it, vi } from 'vitest'
import { zeroAddress } from 'viem'
import { quoteDepositAssetOutFromLoanToken, requiredLoanTokenForDepositAssetOut } from '../../../sdk/morphoBundlerOfficial.js'
import { loadCustomLitePsmRoutes, persistCustomLitePsmRoutes, upsertCustomLitePsmRoute } from './customRoutes'
import { findSupportedLitePsmRouteConfig, resolveDepositAssetRoute, SUPPORTED_LITE_PSM_ROUTES } from './depositFunding'

const preset = SUPPORTED_LITE_PSM_ROUTES[0]
const override = { ...preset, wrapper: '0x1111111111111111111111111111111111111111' } as const

describe('LitePSM routes', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('replaces a pair only on the selected chain and gives custom routes priority over presets', () => {
    const otherChain = { ...preset, chainId: 8453 }
    const customRoutes = upsertCustomLitePsmRoute([otherChain, preset], override)
    expect(customRoutes).toEqual([override, otherChain])
    expect(findSupportedLitePsmRouteConfig({ ...preset, customRoutes })).toEqual(override)
    expect(findSupportedLitePsmRouteConfig(preset)).toEqual(preset)
  })

  it('preserves the legacy storage key and ignores malformed entries', () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) } })
    const key = 'morpho4626.custom-lite-psm-routes.v1'
    storage.set(key, '{')
    expect(loadCustomLitePsmRoutes()).toEqual([])
    storage.set(key, JSON.stringify([{ ...override, chainId: '1' }, null, { ...preset, wrapper: 'invalid' }]))
    expect(loadCustomLitePsmRoutes()).toEqual([override])
    persistCustomLitePsmRoutes([preset])
    expect(JSON.parse(storage.get(key)!)).toEqual([preset])
  })

  it('requires all fee inputs and rounds PSM funding up to the next loan token unit', () => {
    expect(resolveDepositAssetRoute(preset)).toBeNull()
    const route = resolveDepositAssetRoute({
      ...preset, customRoutes: [override], sellGemFeeWad: 10n ** 16n,
      buyGemFeeWad: 0n, to18ConversionFactor: 10n ** 12n,
    })
    expect(route).toMatchObject({ kind: 'psm', psmWrapper: override.wrapper })
    if (!route) throw new Error('Missing route')
    const amount = quoteDepositAssetOutFromLoanToken({ route, loanTokenAmount: 1_000_000n })
    expect(amount).toBe(99n * 10n ** 16n)
    expect(requiredLoanTokenForDepositAssetOut({ route, depositAssetAmount: amount + 1n })).toBe(1_000_001n)
    expect(resolveDepositAssetRoute({ ...preset, vaultAsset: zeroAddress })).toBeNull()
  })
})
