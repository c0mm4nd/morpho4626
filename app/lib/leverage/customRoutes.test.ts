import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeFunctionData, erc20Abi, zeroAddress } from 'viem'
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
    expect(actions[0]).toEqual({ type: 'erc20TransferFrom', args: [preset!.loanToken, 10n, bundler3.generalAdapter1, false] })
    const flash = actions.find((a) => !isRawBundlerAction(a) && a.type === 'morphoFlashLoan')!
    const callback = (flash as unknown as { args: [unknown, unknown, typeof actions] }).args[2]
    expect(callback.filter(isRawBundlerAction).filter(a => a.args[0] === preset!.loanToken).map(a => a.args[1]))
      .toEqual([0n, 30n, 0n].map(amount => encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [preset!.wrapper, amount] })))
    const sellIndex = callback.findIndex((a) => isRawBundlerAction(a) && a.args[0] === preset!.wrapper)
    const move = callback[sellIndex - 1]!
    expect(!isRawBundlerAction(move) && move.type === 'erc20Transfer' && move.args.slice(0, 4)).toEqual([preset!.loanToken, bundler3.bundler3, 30n, bundler3.generalAdapter1])
  })
})

describe('PSM deposit units (acceptance H1/H3)', () => {
  const psm = { kind: 'psm', loanToken: preset!.loanToken, vaultAsset: preset!.vaultAsset, psmWrapper: preset!.wrapper, sellGemFeeWad: 0n, buyGemFeeWad: 0n, to18ConversionFactor: 10n ** 12n } as const
  const snap = {
    borrowAssets: 0n, collateralTokenDecimals: 18, collateralTokenSymbol: 'sUSDS', loanTokenDecimals: 6, loanTokenSymbol: 'USDC',
    maxWrappedFlashLoanShares: 0n, walletLoanTokenBalance: 10n ** 12n, walletLoanTokenAllowanceToAdapter: 10n ** 12n, maxFlashLoanAssets: 10n ** 12n,
  }

  it('parses an explicit total deposit in vault-asset decimals, matching the auto-derived amount', async () => {
    const { depositAssetDecimals, resolveDepositSizing } = await import('./sizing')
    expect(depositAssetDecimals(psm, 6)).toBe(18)
    const common = { flashAssetKind: 'loan-token' as const, walletAssets: '1', flashAssets: '2', finalBorrowAssets: '', depositAssetRoute: psm, snapshot: snap, loanTokenDecimals: 6, vaultAssetSymbol: 'USDS' }
    const auto = resolveDepositSizing({ ...common, totalDepositAssets: '' })
    const explicit = resolveDepositSizing({ ...common, totalDepositAssets: '3' })
    expect(auto.totalDepositAssets).toBe(3n * 10n ** 18n)
    expect(explicit.totalDepositAssets).toBe(auto.totalDepositAssets)
    expect(explicit.requiredLoanTokenForDeposit).toBe(3_000_000n)
  })

  it('sells the wallet assets through the PSM exactly once without a flash loan', async () => {
    const { buildPsmAwareDepositActions, isRawBundlerAction } = await import('./depositFunding')
    const actions = buildPsmAwareDepositActions({
      chainId: 1, account: '0x1111111111111111111111111111111111111111', authorization: {},
      marketParams: { loanToken: preset!.loanToken, collateralToken: '0x2222222222222222222222222222222222222222', oracle: '0x3333333333333333333333333333333333333333', irm: '0x4444444444444444444444444444444444444444', lltv: 9n * 10n ** 17n },
      vault: '0x2222222222222222222222222222222222222222', walletAssets: 1_000_000n, flashAssets: 0n, maxVaultSharePriceE27: 10n ** 27n, borrowSlippageBps: 30n,
      route: psm, bundleHasFlashCallback: false,
      iterations: [{ index: 0, depositAssets: 10n ** 18n, loanTokenSpentForDeposit: 1_000_000n, depositShares: 1n, borrowAssets: 0n, borrowShares: 0n, loanTokenBalanceAfter: 0n, totalDepositAssetsAfter: 0n, totalBorrowAssetsAfter: 0n, borrowAssetsAfter: 0n, borrowSharesAfter: 0n, collateralAfter: 0n }],
    })
    expect(actions.filter(isRawBundlerAction).filter(a => a.args[0] === preset!.loanToken).map(a => a.args[1]))
      .toEqual([0n, 1000000n, 0n].map(amount => encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [preset!.wrapper, amount] })))
    const sells = actions.filter((a) => isRawBundlerAction(a) && a.args[0] === preset!.wrapper)
    expect(sells).toHaveLength(1)
  })
})
