import { AccrualPosition, Market, MarketParams, getChainAddresses } from '@morpho-org/blue-sdk'
import { formatUnits, maxUint256 } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SwapSellQuote } from '../../../sdk/morphoSwapLeverage.js'
import { useSwapEngine } from '../swap/useSwapEngine'
import type { TxStep } from '../tx/useTxFlow'
import { leverageRiskError } from './risk'
import { defaultLeverageForm, useLeverageEngine, type LeverageForm } from './useLeverageEngine'
import type { BaseSnapshot, VaultSnapshot } from './types'

// Supply the hooks with synchronous query results, but run the actual plan builders and wallet tasks.
const mocks = vi.hoisted(() => ({
  query: vi.fn(), detail: vi.fn(), base: vi.fn(), vault: vi.fn(), quote: vi.fn(), position: vi.fn(), latest: vi.fn(), sign: vi.fn(),
}))
vi.mock('react', () => ({
  useMemo: (fn: () => unknown) => fn(), useEffect: () => {}, useState: (value: unknown) => [value, vi.fn()],
}))
vi.mock('@tanstack/react-query', () => ({ onlineManager: { isOnline: () => true }, useQuery: mocks.query }))
vi.mock('@/hooks/use-online', () => ({ useOnline: () => true }))
vi.mock('@/lib/blue/useMarketDetail', () => ({ useMarketDetail: mocks.detail }))
vi.mock('./snapshots', () => ({ fetchBaseSnapshot: mocks.base, fetchVaultSnapshot: mocks.vault }))
vi.mock('../swap/velora', () => ({ fetchSellQuote: mocks.quote }))
vi.mock('@morpho-org/blue-sdk-viem', async importOriginal => ({
  ...await importOriginal<typeof import('@morpho-org/blue-sdk-viem')>(), fetchAccrualPosition: mocks.position, fetchPosition: mocks.latest,
}))
vi.mock('wagmi', () => ({
  useAccount: () => ({ address: user }), useConfig: () => ({}), usePublicClient: () => ({}),
  useReadContracts: () => ({ data: [{ status: 'success', result: 1n }, { status: 'success', result: false }] }),
}))
vi.mock('wagmi/actions', () => ({ readContracts: async () => [1n, false], signTypedData: mocks.sign }))

const user = '0x1111111111111111111111111111111111111111'
const params = new MarketParams({
  loanToken: '0x2222222222222222222222222222222222222222',
  collateralToken: '0x3333333333333333333333333333333333333333',
  oracle: '0x4444444444444444444444444444444444444444',
  irm: '0x5555555555555555555555555555555555555555',
  lltv: 860000000000000000n,
})
const { loanToken, collateralToken } = params
const { bundler3 } = getChainAddresses(1)
const loose = { minHealthAfter: '1.01', maxLtvAfter: '90' }
const routes = [
  ['direct', 'deposit'], ['psm', 'deposit'], ['swap', 'deposit'], ['direct', 'redeem'], ['swap', 'redeem'],
] as const

function setup(route: 'direct' | 'psm' | 'swap', mode: LeverageForm['mode']) {
  const deposit = mode === 'deposit'
  const market = new Market({
    params, price: 10n ** 36n, lastUpdate: 1n, fee: 0n,
    totalSupplyAssets: 10_000_000n, totalSupplyShares: 10_000_000_000_000n,
    totalBorrowAssets: 2_000_000n, totalBorrowShares: 2_000_000_000_000n,
  })
  const position = new AccrualPosition({
    user, supplyShares: 0n, collateral: deposit ? 0n : 1_400_000n, borrowShares: deposit ? 0n : route === 'swap' ? 1_199_000_000_000n : 1_190_000_000_000n,
  }, market)
  const base: BaseSnapshot = {
    market, marketId: market.id, marketParams: params, accrualPosition: position, collateral: position.collateral,
    borrowShares: position.borrowShares, borrowAssets: position.borrowAssets, estimatedFullRepayAssets: position.borrowAssets,
    morphoNonce: 1n, isBundlerAuthorized: false, bundler3: bundler3.bundler3, generalAdapter1: bundler3.generalAdapter1,
    loanTokenSymbol: 'USD', collateralTokenSymbol: 'vUSD', loanTokenDecimals: 0, collateralTokenDecimals: 0,
    maxFlashLoanAssets: market.liquidity, maxWrappedFlashLoanShares: 0n, marketBorrowLiquidityAssets: market.liquidity,
    walletLoanTokenBalance: 200_000n, walletLoanTokenAllowanceToAdapter: 200_000n,
  }
  const asset = route === 'psm' ? '0x6666666666666666666666666666666666666666' : loanToken
  const vault: VaultSnapshot = {
    asset, assetSymbol: 'USD', assetDecimals: 0, depositAssets: 1_200_000n, previewDepositShares: 1_200_000n,
    depositValue: 1_200_000n, redeemCost: 200_000n, redeemShares: 200_000n, previewRedeemAssets: 200_000n,
    wrappedFlashLoanTargetAssets: 0n, wrappedFlashLoanRequestedShares: 0n, wrappedFlashLoanShares: 0n,
    wrappedFlashLoanRedeemAssets: 0n, wrappedFlashLoanRepaymentAssets: 0n,
    depositAssetRoute: route === 'psm'
      ? { kind: 'psm', loanToken, vaultAsset: asset, psmWrapper: params.irm, to18ConversionFactor: 1n, sellGemFeeWad: 0n, buyGemFeeWad: 0n }
      : { kind: 'direct', loanToken, vaultAsset: asset },
  }
  const quote: SwapSellQuote = {
    augustus: '0x6A000F20005980200259B80c5102003040001068', callData: '0xdeadbeef',
    srcToken: deposit ? loanToken : collateralToken, dstToken: deposit ? collateralToken : loanToken,
    srcAmount: deposit ? 1_200_000n : 200_000n, quotedDstAmount: deposit ? 1_207_000n : 200_000n,
    minDstAmount: deposit ? 1_200_000n : 199_000n, offsets: { exactAmount: 132n, limitAmount: 164n, quotedAmount: 196n },
  }
  mocks.query.mockImplementation(({ queryKey: [, key] }) => ({
    data: key === 'sell' ? quote : key === 'base' || key === 'market-config' ? base : vault,
  }))
  mocks.detail.mockReturnValue({ user, position, market, loan: { decimals: 0 }, collateral: { decimals: 0 }, loanBalance: base.walletLoanTokenBalance })
  mocks.base.mockResolvedValue(base)
  mocks.vault.mockResolvedValue(vault)
  mocks.position.mockResolvedValue({ ...position, market, accrueInterest: () => position })
  mocks.latest.mockResolvedValue(position)
  mocks.quote.mockResolvedValue(quote)

  function preview(overrides: Partial<LeverageForm> = {}) {
    const form: LeverageForm = {
      ...defaultLeverageForm, ...loose, mode, marketId: market.id, route: route === 'swap' ? 'swap' : 'vault',
      walletAssets: '200000', flashAssets: '1000000', repayAssets: '190000', withdrawCollateral: '200000',
      withdrawAll: false, depositSlippageBps: '0', ...overrides,
    }
    if (route === 'swap') {
      const swap = useSwapEngine(1, form, true)
      expect(swap.plan.error).toBe('')
      return { ...swap, after: swap.plan.result!.finalPosition }
    }
    const engine = useLeverageEngine(1, form)
    expect(engine.draft.error).toBe('')
    return { ...engine, after: engine.after! }
  }

  function worsen() {
    if (route === 'swap') mocks.quote.mockResolvedValue({ ...quote, minDstAmount: quote.minDstAmount - 1n })
    else {
      const fresh = new AccrualPosition(position, new Market({ ...market, price: 10n ** 36n - 10n ** 30n }))
      mocks.base.mockResolvedValue({ ...base, market: fresh.market, accrualPosition: fresh })
    }
  }
  return { preview, worsen, quote, vault, base }
}

async function runTask(steps: TxStep[]) {
  const task = steps.find(step => step.kind === 'task')
  if (!task) throw new Error('Missing rebuild')
  return (await task.run()) ?? []
}

beforeEach(() => vi.clearAllMocks())

describe.each(routes)('%s %s risk limits', (route, mode) => {
  it.each(['borrowShares', 'collateral'] as const)('stops if %s changes during the final quote', async field => {
    const { preview, base, quote, vault } = setup(route, mode)
    if (mode === 'redeem') {
      vault.redeemShares = vault.previewRedeemAssets = 1_400_000n
      quote.srcAmount = quote.quotedDstAmount = 1_400_000n
      quote.minDstAmount = 1_393_000n
    }
    const engine = preview(mode === 'redeem' ? { repayAssets: '', withdrawAll: true } : {})
    const checked = await runTask(engine.buildSteps(engine.after.healthFactor))
    const pricing = route === 'swap' ? mocks.quote : mocks.vault
    // Vault deposits have a second, sized preview after the metadata read.
    if (route !== 'swap' && mode === 'deposit') pricing.mockResolvedValueOnce(vault)
    pricing.mockImplementationOnce(async () => {
      // A position read started in parallel with pricing would still see the old amounts.
      await Promise.resolve()
      mocks.latest.mockResolvedValue({ ...base, [field]: base[field] + 1n })
      return route === 'swap' ? quote : vault
    })
    await expect(runTask(checked)).rejects.toThrow(/confirm again/)
    expect(mocks.latest).toHaveBeenLastCalledWith(user, base.marketId, expect.anything(), { chainId: 1, blockTag: 'latest' })
    expect(mocks.sign).not.toHaveBeenCalled()
  })

  it('blocks either limit even with explicit consent and requires consent when both pass', () => {
    const { preview } = setup(route, mode)
    const engine = preview()
    const health = engine.after.healthFactor!
    expect(health).toBe(1032n * 10n ** 15n)
    expect(engine.riskError).toBe('')
    expect(engine.buildSteps()).toEqual([])
    expect(engine.buildSteps(health)).toHaveLength(1)
    for (const limits of [{ minHealthAfter: '1.10' }, { maxLtvAfter: '83' }, { minHealthAfter: '1.10', maxLtvAfter: '83' }]) {
      const blocked = preview(limits)
      expect(blocked.riskError).toMatch(/risk limits/)
      expect(blocked.buildSteps(health)).toEqual([])
    }
  })

  it.each(['minHealthAfter', 'maxLtvAfter'] as const)('enforces %s at both rebuilds even within 1 bp', async field => {
    const { preview, worsen } = setup(route, mode)
    const { after } = preview()
    const value = field === 'minHealthAfter' ? formatUnits(after.healthFactor!, 18) : formatUnits(after.ltv!, 16)
    const engine = preview({ [field]: value })
    const steps = engine.buildSteps(after.healthFactor)
    const checked = await runTask(steps)
    expect(checked.map(step => step.kind)).toEqual(mode === 'deposit' ? ['approve', 'task'] : ['task'])
    worsen()
    await expect(runTask(steps)).rejects.toThrow(/risk limits/)
    await expect(runTask(checked)).rejects.toThrow(/risk limits/)
    expect(mocks.sign).not.toHaveBeenCalled()
  })
})

it.each(['swap', 'direct', 'psm'] as const)('guards the first %s approval against a changed position', async route => {
  const { preview, base } = setup(route, 'deposit')
  const engine = preview()
  const [approve] = await runTask(engine.buildSteps(engine.after.healthFactor))
  if (approve?.kind !== 'approve' || !approve.beforeSign) throw Error('Missing approval guard')
  mocks.latest.mockResolvedValue({ ...base, collateral: base.collateral + 1n })
  await expect(approve.beforeSign()).rejects.toThrow(/confirm again/)
})

it('keeps the guard on the raw transaction when no authorization signature is required', async () => {
  const { preview, base } = setup('direct', 'redeem')
  base.isBundlerAuthorized = true
  const engine = preview({ autoRevoke: false })
  const checked = await runTask(engine.buildSteps(engine.after.healthFactor))
  const [bundle] = await runTask(checked)
  expect(mocks.sign).not.toHaveBeenCalled()
  if (bundle?.kind !== 'raw' || !bundle.beforeSign) throw Error('Missing transaction guard')
  mocks.latest.mockResolvedValue({ ...base, borrowShares: base.borrowShares + 1n })
  await expect(bundle.beforeSign()).rejects.toThrow(/confirm again/)
})

it.each(['deposit', 'redeem'] as const)('uses the minimum swap output even when the quoted %s outcome passes', mode => {
  const { preview, quote } = setup('swap', mode)
  const limits = { minHealthAfter: '1.033', maxLtvAfter: '83.3' }
  const engine = preview(limits)
  expect(engine.after.collateral).toBe(1_200_000n)
  expect(engine.after.borrowAssets).toBe(1_000_000n)
  expect(engine.riskError).toMatch(/risk limits/)
  quote.minDstAmount = quote.quotedDstAmount
  expect(preview(limits).riskError).toBe('')
})

it('enforces the limits above the warning threshold without requiring consent', () => {
  const { preview, quote } = setup('swap', 'deposit')
  quote.minDstAmount = 1_250_000n
  quote.quotedDstAmount = 1_256_282n
  expect(preview().after.healthFactor).toBe(1075n * 10n ** 15n)
  expect(preview().buildSteps()).toHaveLength(1)
  expect(preview({ minHealthAfter: '', maxLtvAfter: '' }).buildSteps()).toHaveLength(1)
  expect(preview({ minHealthAfter: '1.10' }).buildSteps()).toEqual([])
  expect(preview({ maxLtvAfter: '79' }).buildSteps()).toEqual([])
})

it.each(['direct', 'swap'] as const)('allows a debt-free %s exit with null LTV even under tight limits', async route => {
  const { preview, quote, vault } = setup(route, 'redeem')
  vault.redeemShares = vault.previewRedeemAssets = 1_400_000n
  quote.srcAmount = quote.quotedDstAmount = 1_400_000n
  quote.minDstAmount = 1_393_000n
  const exit = preview({ repayAssets: '', withdrawAll: true, minHealthAfter: '10', maxLtvAfter: '1' })
  expect(exit.after.collateral).toBe(0n)
  expect(exit.after.ltv).toBeNull()
  expect(exit.after.healthFactor).toBe(maxUint256)
  expect(exit.riskError).toBe('')
  expect(await runTask(exit.buildSteps())).toMatchObject([{ kind: 'task', wallet: true }])
})

it('rejects missing prices and invalid limits while debt remains', () => {
  const { after } = setup('swap', 'redeem').preview()
  const unknown = new AccrualPosition(after, new Market({ ...after.market, price: undefined }))
  expect(leverageRiskError(unknown, loose)).toMatch(/risk limits/)
  for (const invalid of [{ maxLtvAfter: '101' }, { minHealthAfter: '0' }, { minHealthAfter: 'abc' }]) {
    expect(leverageRiskError(after, { ...loose, ...invalid })).not.toBe('')
  }
})

describe.each(['direct', 'swap'] as const)('%s position confirmation', route => {
  it.each([-1n, 0n, 1n])('applies the exemption at debt plus %s base units only when no shares remain', async delta => {
    const { preview, quote, vault, base } = setup(route, 'redeem')
    vault.redeemShares = vault.previewRedeemAssets = quote.srcAmount = quote.quotedDstAmount = 1_200_000n
    quote.minDstAmount = base.borrowAssets + delta
    const exit = preview({
      repayAssets: String(quote.minDstAmount), withdrawCollateral: '1200000', minHealthAfter: '1000000', maxLtvAfter: '0.00001',
    })
    expect(exit.after.borrowShares === 0n).toBe(delta >= 0n)
    if (delta < 0n) {
      expect(exit.riskError).toMatch(/risk limits/)
      expect(exit.buildSteps()).toEqual([])
    } else {
      expect(exit.riskError).toBe('')
      expect(await runTask(exit.buildSteps())).toMatchObject([{ kind: 'task', wallet: true }])
    }
  })

  it.each(['borrowShares', 'collateral'] as const)('rejects a change in %s at either rebuild', async field => {
    const { preview, quote, vault, base } = setup(route, 'redeem')
    vault.redeemShares = vault.previewRedeemAssets = quote.srcAmount = quote.quotedDstAmount = 1_300_000n
    quote.minDstAmount = 1_293_500n
    const exit = preview({ repayAssets: '', withdrawCollateral: '1300000', minHealthAfter: '10', maxLtvAfter: '1' })
    expect(exit.after.borrowShares).toBe(0n)
    expect(exit.after.collateral).toBe(100_000n)
    const steps = exit.buildSteps()
    const checked = await runTask(steps)
    const changed = new AccrualPosition({ ...base.accrualPosition, [field]: base[field] + 1n }, base.market)
    mocks.position.mockResolvedValue(changed)
    mocks.base.mockResolvedValue({ ...base, [field]: changed[field], accrualPosition: changed })
    await expect(runTask(steps)).rejects.toThrow(/confirm again/)
    await expect(runTask(checked)).rejects.toThrow(/confirm again/)
    expect(mocks.sign).not.toHaveBeenCalled()
  })
})

describe.each(['direct', 'psm'] as const)('%s share conversion cost', route => {
  it.each(['0', '30', '101'])('separates a %s bp budget from a lossless conversion', depositSlippageBps => {
    const { preview } = setup(route, 'deposit')
    const engine = preview({ depositSlippageBps })
    expect(engine).toMatchObject({ cost: { warnings: [], bps: 0n, roundingBps: 0n } })
  })
  it('warns on a one per mille loss and blocks at one percent including both refreshes', async () => {
    const { preview, vault } = setup(route, 'deposit')
    vault.depositValue = 1_198_800n
    const engine = preview()
    expect(engine).toMatchObject({ cost: { warnings: [expect.stringMatching(/0.1%/)] } })
    const steps = engine.buildSteps(engine.after.healthFactor)
    const checked = await runTask(steps)
    vault.depositValue = 1_188_000n
    expect(preview().riskError).toMatch(/too small/)
    await expect(runTask(steps)).rejects.toThrow(/too small/)
    await expect(runTask(checked)).rejects.toThrow(/too small/)
    expect(mocks.sign).not.toHaveBeenCalled()
  })
})

it('stops Velora when the minimum net oracle value falls below 99% during repricing', async () => {
  const { preview, quote } = setup('swap', 'deposit')
  quote.quotedDstAmount = 1_190_000n
  quote.minDstAmount = 1_188_000n
  const engine = preview()
  const steps = engine.buildSteps(engine.after.healthFactor)
  const checked = await runTask(steps)
  mocks.quote.mockResolvedValue({ ...quote, quotedDstAmount: 1_190_000n, minDstAmount: 1_187_999n })
  await expect(runTask(steps)).rejects.toThrow(/oracle/)
  await expect(runTask(checked)).rejects.toThrow(/oracle/)
  expect(mocks.sign).not.toHaveBeenCalled()
})
