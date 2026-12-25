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

describe('PSM-aware deposit actions', () => {
  it('moves loan tokens from GeneralAdapter1 to Bundler3 before each sellGem raw call', async () => {
    const { buildPsmAwareDepositActions, isRawBundlerAction } = await import('./depositFunding')
    const { getChainAddresses } = await import('@morpho-org/blue-sdk')
    const { bundler3 } = getChainAddresses(1)
    const route = { kind: 'psm', loanToken: preset!.loanToken, vaultAsset: preset!.vaultAsset, psmWrapper: preset!.wrapper, sellGemFeeWad: 0n, buyGemFeeWad: 0n, to18ConversionFactor: 10n ** 12n } as const
    const actions = buildPsmAwareDepositActions({
      chainId: 1, account: '0x1111111111111111111111111111111111111111', authorization: {},
      marketParams: { loanToken: preset!.loanToken, collateralToken: '0x2222222222222222222222222222222222222222', oracle: '0x3333333333333333333333333333333333333333', irm: '0x4444444444444444444444444444444444444444', lltv: 9n * 10n ** 17n },
      vault: '0x2222222222222222222222222222222222222222', walletAssets: 10n, flashAssets: 20n, maxVaultSharePriceE27: 10n ** 27n, borrowSlippageBps: 30n,
      route, bundleHasFlashCallback: true,
      iterations: [{ index: 0, depositAssets: 30n * 10n ** 12n, loanTokenSpentForDeposit: 30n, depositShares: 1n, borrowAssets: 20n, borrowShares: 20n, loanTokenBalanceAfter: 0n, totalDepositAssetsAfter: 0n, totalBorrowAssetsAfter: 0n, borrowAssetsAfter: 0n, borrowSharesAfter: 0n, collateralAfter: 0n }],
    })
    const flash = actions.find((a) => !isRawBundlerAction(a) && a.type === 'morphoFlashLoan')!
    const callback = (flash as unknown as { args: [unknown, unknown, typeof actions] }).args[2]
    const sellIndex = callback.findIndex((a) => isRawBundlerAction(a) && a.args[0] === preset!.wrapper)
    const move = callback[sellIndex - 1]!
    expect(!isRawBundlerAction(move) && move.type === 'erc20Transfer' && move.args.slice(0, 4)).toEqual([preset!.loanToken, bundler3.bundler3, 30n, bundler3.generalAdapter1])
  })
})
