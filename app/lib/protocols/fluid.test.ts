import { verifiedLiquidationRate } from './positions/fluid'
import { zeroAddress } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { fetchFluidVaults, fluidHealth } from './fluid'

describe('Fluid liquidation price (raw units, 1e27)', () => {
  it('handles 18-decimal collateral against 6-decimal debt without rescaling twice', () => {
    expect(fluidHealth(10n ** 18n, 1000n * 10n ** 6n, 1500n * 10n ** 15n, 9000)).toBe(135n * 10n ** 16n)
  })
  it('keeps a genuine zero but does not infer one from missing prices or no debt', () => {
    expect(fluidHealth(0n, 1n, 1n, 9000)).toBe(0n)
    expect(fluidHealth(1n, 1n, 0n, 9000)).toBeUndefined()
    expect(fluidHealth(1n, 0n, 1n, 9000)).toBeUndefined()
  })
  it('floors a fractional WAD', () => {
    expect(fluidHealth(1n, 3n, 10n ** 27n, 10000)).toBe(10n ** 18n / 3n)
  })
})

it('skips a malformed Fluid vault without discarding adjacent rates and reward tokens', async () => {
  const token = { address: zeroAddress, symbol: 'T', decimals: 18 }
  const vault = {
    address: zeroAddress, id: '1', type: '1', supplyToken: { token0: token }, borrowToken: { token0: token },
    totalSupply: '10', totalBorrow: '1', collateralFactor: 7000, liquidationThreshold: 8000,
    liquidationMaxLimit: 9000, liquidationPenalty: 100, withdrawalGap: 100,
    supplyRate: { vault: { rate: '100' } }, borrowRate: { vault: { rate: '200' } },
    borrowLimit: '1', minimumBorrowing: '1', rewards: [{ type: 'supply', token, rate: '158' }],
  }
  vi.stubGlobal('fetch', async () => Response.json([vault, { ...vault, totalBorrow: 'bad' }]))
  try {
    expect(await fetchFluidVaults(1)).toMatchObject({ partial: true, rows: [{ id: '1', rewards: [{ rate: 158 }] }] })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('rejects a resolver fallback, zero or a failed liquidation read', () => {
  expect(verifiedLiquidationRate(42n, 42n)).toBe(42n)
  expect(verifiedLiquidationRate(42n, 43n)).toBe(0n)
  expect(verifiedLiquidationRate(42n)).toBe(0n)
  expect(verifiedLiquidationRate(0n, 0n)).toBe(0n)
})
