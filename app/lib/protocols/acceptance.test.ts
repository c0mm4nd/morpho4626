import { describe, expect, it, vi, afterEach } from 'vitest'
import { zeroAddress } from 'viem'
import { fmt } from '@/lib/format'
import { aaveReserveRow, parseAaveMarkets } from './aave'
import { matchesFee } from './earn'
import { listaPrice, listaRates } from './lista'
import { sparkFlags, sparkLiquidity } from './spark'
import { fluidVaultRow, type FluidVault } from './fluid'
import { fluidPositions } from './positions/fluid'
import { batch, type Context } from './positions/shared'
import { healthNotice } from '@/lib/dashboard/other'

vi.mock('wagmi/actions', () => ({
  getBlockNumber: async () => 26716916n,
  readContract: vi.fn(async () => [20460n]),
  readContracts: vi.fn(),
}))
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers() })

const token = { address: zeroAddress, symbol: 'USDC', decimals: 6 }
const pair = { token0: token, token1: { ...token, symbol: 'USDT' } }
const dex = { address: zeroAddress, token0PerShare: '1', token1PerShare: '1' }
const rate = { vault: { rate: 0 }, liquidity: { token0: 642, token1: 562 }, dex: { trading: 26 } }
const vault: FluidVault = {
  id: '100', type: '1', address: zeroAddress, supplyToken: pair, borrowToken: pair,
  supplyDexData: dex, borrowDexData: dex, supplyRate: rate, borrowRate: rate,
  totalSupply: '10', totalBorrow: '5', collateralFactor: 8500, liquidationThreshold: 9500,
  withdrawalGap: 0, liquidationPenalty: 100, liquidationMaxLimit: 9800, borrowLimit: '100', minimumBorrowing: '1',
  oraclePriceLiquidate: String(2n * 10n ** 27n),
}

describe('Fluid resolver and smart rates', () => {
  async function liquidated(supply: bigint, borrow: bigint, price = 10n ** 27n, direct: bigint | null = price) {
    const { readContracts } = await import('wagmi/actions')
    const result = [
      { nftId: 20460n, owner: zeroAddress, isLiquidated: true, supply, borrow, beforeSupply: 100n },
      { vault: zeroAddress, configs: { oracle: zeroAddress, oraclePriceLiquidate: price, liquidationThreshold: 9000 } },
    ]
    vi.mocked(readContracts).mockResolvedValueOnce([{ status: 'success', result }])
    if (borrow) vi.mocked(readContracts).mockResolvedValueOnce([direct == null
      ? { status: 'failure', error: new Error('Oracle reverted') }
      : { status: 'success', result: direct }])
    if (direct == null) vi.mocked(readContracts).mockRejectedValueOnce(new Error('Oracle unavailable'))
    const signal = new AbortController().signal
    const client = { fetchQuery: async () => ({ rows: [vault] }) }
    return fluidPositions({ chainId: 1, user: zeroAddress, client, signal } as unknown as Context)
  }

  it('keeps residual balances, using the same resolver price and LT even if REST quotes double', async () => {
    const { holdings } = await liquidated(4n, 3n)
    expect(holdings[0]?.label).toContain('已被部分清算')
    expect(holdings[0]?.balances.map((b) => b.amount)).toEqual([4n, 3n])
    expect(holdings[0]?.health).toBe(1200000000000000000n)
    expect((await liquidated(4n, 3n, 0n)).holdings[0]?.health).toBeUndefined()
  })

  it.each([null, 43n])('keeps balances but reports unknown HF on a resolver fallback (%s)', async (direct) => {
    const { readContract, readContracts } = await import('wagmi/actions')
    const { holdings } = await liquidated(4n, 3n, 42n, direct)
    expect(holdings[0]?.health).toBeUndefined()
    expect(holdings[0]?.balances).toHaveLength(2)
    expect(readContract).toHaveBeenCalledWith(undefined, expect.objectContaining({ blockNumber: 26716916n }))
    expect(readContracts).toHaveBeenNthCalledWith(1, undefined, expect.objectContaining({ blockNumber: 26716916n }))
    expect(readContracts).toHaveBeenNthCalledWith(2, undefined, expect.objectContaining({
      blockNumber: 26716916n, contracts: [expect.objectContaining({ functionName: 'getExchangeRateLiquidate' })],
    }))
  })

  it('hides only positions with neither collateral nor debt', async () => {
    expect((await liquidated(0n, 0n)).holdings).toEqual([])
    expect((await liquidated(0n, 1n)).holdings[0]?.health).toBe(0n)
    expect((await liquidated(1n, 0n)).holdings).toHaveLength(1)
  })

  it.each(['2', '3', '4'] as const)('does not quote the vault adjustment as the T%s smart rate', (type) => {
    const row = fluidVaultRow(1, { ...vault, type })
    expect(row.borrowApy).toBe(type === '2' ? 0 : undefined)
    expect(row.supplyApy).toBe(type === '3' ? 0 : undefined)
    expect(row.fluid?.borrowRate).toEqual(rate)
  })
})

describe('AaveKit reserve validation', () => {
  const amount = { raw: '15', decimals: 6 }
  const pct = { value: '0' }
  const reserve = {
    underlyingToken: token, aToken: { ...token, name: 'aUSDC' }, isPaused: false, isFrozen: false,
    usdOracleAddress: zeroAddress, interestRateStrategyAddress: zeroAddress,
    supplyInfo: {
      total: amount, apy: pct, maxLTV: pct, liquidationThreshold: { value: '0.78' }, liquidationBonus: pct,
      canBeCollateral: false, supplyCapReached: false, supplyCap: { amount },
    },
    borrowInfo: null, isolationModeConfig: { canBeCollateral: false, canBeBorrowed: true, debtCeiling: { usd: '0' } },
    size: { usd: '2' }, eModeInfo: [], incentives: [{ __typename: 'SupplyPointsIncentive', name: 'Points', multiplier: 2 }],
  }
  it.each([
    { supplyInfo: { ...reserve.supplyInfo, canBeCollateral: true, maxLTV: null } },
    { supplyInfo: { ...reserve.supplyInfo, supplyCap: { amount: { ...amount, raw: 'x' } } } },
    { eModeInfo: [null] }, { borrowInfo: { total: null } }, { aToken: { ...token, name: {} } },
  ])('skips a broken reserve and preserves nonzero LT even when base LTV is zero', (fault) => {
    const parsed = parseAaveMarkets(1, [{
      address: zeroAddress, chain: { chainId: 1 }, name: 'Core', supplyReserves: [{ ...reserve, ...fault }, reserve],
    }])
    expect(parsed.partial).toBe(true)
    const m = parsed.markets[0]!
    expect(m.supplyReserves).toHaveLength(1)
    expect(aaveReserveRow(m, m.supplyReserves[0]!)).toMatchObject({
      maxLtv: 0, lltv: 0.78, flags: ['Borrowable in isolation'], aave: { incentives: reserve.incentives },
    })
  })
})

it('uses Spark DAI cash and debt at block 26716716, with no fallback when balanceOf fails', () => {
  const debt = 214613042113631946839292012n
  const cash = 64528829088072592239539737n
  expect(sparkLiquidity(cash, debt)).toEqual({ liquidityAssets: cash, utilization: 0.7688314232104404 })
  expect(sparkLiquidity(undefined, debt).utilization).toBeUndefined()
  expect(sparkLiquidity(0n, debt).utilization).toBe(1)
  expect(sparkLiquidity(0n, 0n).utilization).toBe(0)
  expect(sparkFlags(undefined, 1n << 61n)).toEqual(['Pause status unknown', 'Borrowable in isolation'])
  expect(sparkFlags(true, 1n << 212n)).toEqual(['Paused', 'Isolated collateral'])
})

it.each(['aave', 'spark'] as const)('flags partial %s balances alongside the independent pool HF', (protocol) => {
  const pool = { protocol, chainId: 1, kind: 'markets' as const }
  const row = { label: 'Pool', health: 1n, balances: [] }
  expect(healthNotice({ ...pool, incomplete: true }, row)).toContain('balances may be incomplete')
  expect(healthNotice({ ...pool, incomplete: false }, row)).toBeUndefined()
})

it.each(['recovered', 'failed', 'stalled', 'cancelled'])('retries only missing positions on the affected chain once (%s)', async outcome => {
  vi.useFakeTimers()
  const { readContracts } = await import('wagmi/actions')
  const controller = new AbortController()
  const failure = { status: 'failure' as const, error: new Error() }
  vi.mocked(readContracts).mockResolvedValueOnce([failure, { status: 'success', result: 2n }])
  if (outcome === 'stalled') vi.mocked(readContracts).mockReturnValueOnce(new Promise(() => {}))
  if (outcome === 'failed') vi.mocked(readContracts).mockResolvedValueOnce([failure])
  if (outcome === 'recovered') vi.mocked(readContracts).mockResolvedValueOnce([{ status: 'success', result: 0n }])
  const call = { address: zeroAddress, abi: [], functionName: 'position' }
  const values = batch({ chainId: 56, signal: controller.signal } as Context, [call, { ...call, functionName: 'other' }], 123n)
  await vi.advanceTimersByTimeAsync(700)
  expect(readContracts).toHaveBeenCalledOnce()
  if (outcome === 'cancelled') controller.abort()
  await vi.advanceTimersByTimeAsync(12_100)
  expect(await values).toEqual([outcome === 'recovered' ? 0n : undefined, 2n])
  expect(readContracts).toHaveBeenCalledTimes(outcome === 'cancelled' ? 1 : 2)
  if (outcome !== 'cancelled') expect(readContracts).toHaveBeenLastCalledWith(undefined, {
    batchSize: 4096, blockNumber: 123n, allowFailure: true, contracts: [{ ...call, chainId: 56 }],
  })
})

it('shows wstETH/WETH broker APR per term without a floating loan or supply APY', () => {
  const terms = ['1052281910468445388800000000', '1050057148320851968000000000', '1020000000000000000000000000']
    .map((apr, i) => ({ termId: String(i + 1), duration: String([7, 14, 30][i]! * 86400), apr }))
  const rates = listaRates({ termType: 1, rate: 0.02, terms }, 1, 10n ** 17n)
  expect(rates.terms?.map((t) => [t.days, fmt.pct(t.apr)])).toEqual([[7, '5.23%'], [14, '5.01%'], [30, '2.00%']])
  expect(rates.borrowApy).toBeUndefined()
  expect(rates.supplyApy).toBeUndefined()
  expect(listaRates({ termType: 0, rate: 0.03 }, 1, 10n ** 17n).supplyApy).toBeCloseTo(0.027)
  expect(listaPrice({ liquidity: 0, liquidityUsd: 0 }, 99990000n)).toBe(0.9999)
  expect(listaPrice({ liquidity: 0, liquidityUsd: 0 })).toBeNull()
})

it('excludes unknown fees from any active ceiling including zero', () => {
  expect(matchesFee(undefined, 0)).toBe(false)
  expect(matchesFee(undefined, 1)).toBe(false)
  expect(matchesFee(undefined, undefined)).toBe(true)
  expect(matchesFee(0, 0)).toBe(true)
  expect(matchesFee(0.01, 0)).toBe(false)
})
