import { maxUint256, zeroAddress, type Address, type PublicClient } from 'viem'
import { describe, expect, it } from 'vitest'
import { readPool, verifiedPoolAsset, type PoolTarget } from './read'
import { pendingTreasury, RAY } from './math'

const provider: Address = '0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e'
const pool: Address = '0x1111111111111111111111111111111111111111'
const asset: Address = '0x2222222222222222222222222222222222222222'
const aToken: Address = '0x3333333333333333333333333333333333333333'
const source: Address = '0x4444444444444444444444444444444444444444'
const target: PoolTarget = { user: zeroAddress, protocol: 'aave', chainId: 1, pool, asset, decimals: 6, aToken }

type Read = { functionName: string; address: Address; args?: unknown[] }
function mock(spark: boolean, overrides: Record<string, unknown> = {}) {
  const config = (1n << 168n) | (6n << 48n) | (1n << 56n) | (8000n << 16n) | 7500n
  const defaults: Record<string, unknown> = {
    ADDRESSES_PROVIDER: provider, getPool: pool, getPriceOracle: provider, POOL_REVISION: spark ? 4n : 12n,
    getUserConfiguration: 2n << 10n, getUserAccountData: [100n, 0n, 90n, 9200n, 9000n, maxUint256],
    getUserEMode: 1n, balanceOf: 0n, allowance: 0n, decimals: 6, getReserveAddressById: asset,
    getEModeCategoryData: { ltv: 9000, threshold: 9200, source }, getEModeCategoryCollateralBitmap: 32n,
    getEModeCategoryBorrowableBitmap: 32n, getEModeCategoryLtvzeroBitmap: 0n, getIsEModeCategoryIsolated: false,
    getReserveData: [config, RAY, 0n, RAY, 0n, 0n, 0, 5, aToken, pool, pool, pool, 0n, 0n, 0n],
    getAssetPrice: 100n, getReserveNormalizedIncome: RAY, getReserveNormalizedVariableDebt: RAY,
    scaledTotalSupply: 1000000n, totalSupply: 0n, getVirtualUnderlyingBalance: 0n,
    ...overrides,
  }
  const read = ({ functionName, address, args }: Read) => {
    if (functionName === 'scaledBalanceOf') return address === aToken ? 1000000n : 0n
    if (functionName === 'getAssetPrice') expect(args).toEqual([spark ? source : asset])
    if (functionName === 'getReserveAddressById') expect(args).toEqual([5])
    if (!(functionName in defaults)) throw Error(functionName)
    return defaults[functionName]
  }
  return {
    getBlock: async () => ({ number: 11n, timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
    readContract: async (req: Read & { blockNumber: bigint }) => {
      expect(req.blockNumber).toBe(11n)
      return read(req)
    },
    multicall: async ({ contracts, blockNumber }: { contracts: Read[]; blockNumber: bigint }) => {
      expect(blockNumber).toBe(11n)
      return contracts.map(read)
    },
  } as unknown as PublicClient
}

describe.each(['aave', 'spark'] as const)('%s pinned account reads', protocol => {
  const spark = protocol === 'spark'
  it('uses category parameters and the correct price source at a non-contiguous reserve id', async () => {
    const state = await readPool(mock(spark), { ...target, protocol })
    expect(state.reserve).toMatchObject({ collateral: true, ltv: 9000n, threshold: 9200n, modeBorrowable: true })
    expect(state.others).toHaveLength(0)
  })
  it('rejects a different Pool or a reconstructed HF mismatch', async () => {
    await expect(readPool(mock(spark, { getPool: asset }), { ...target, protocol })).rejects.toThrow(/mismatch/)
    const mismatch = mock(spark, { getUserAccountData: [100n, 0n, 90n, 9200n, 9000n, 1n] })
    await expect(readPool(mismatch, { ...target, protocol })).rejects.toThrow(/differs/)
  })
})
it('rejects an unknown Aave provider even if it reports the listed Pool', async () => {
  await expect(readPool(mock(false, { ADDRESSES_PROVIDER: asset }), target)).rejects.toThrow(/provider/)
})
it('includes accrued treasury shares in the supply cap', () => {
  expect(pendingTreasury(1000000n, RAY, RAY * 11n / 10n, 2n * RAY, 1000n, true)).toBe(5000n)
})

it.each(['aave', 'spark'] as const)('decodes legacy isolation bits only where applicable (%s)', async protocol => {
  const config = (1n << 168n) | (6n << 48n) | (1n << 56n) | (8000n << 16n) | 7500n | (1n << 212n) | (1n << 62n)
  const state = await readPool(mock(protocol === 'spark', {
    getReserveData: [config, RAY, 0n, RAY, 0n, 0n, 0, 5, aToken, pool, pool, pool, 0n, 0n, 0n],
  }), { ...target, protocol })
  expect(state.reserve.siloed).toBe(protocol === 'spark')
  expect(state.reserve.ceiling).toBe(protocol === 'spark' ? 1n : 0n)
})

it('verifies the recovery token and spender without any batch, oracle, account or configuration preview', async () => {
  const client = (current: Address, reserve: Address, poolProvider = provider) => ({
    readContract: async (req: Read & { account: Address }) => {
      expect(req.account).toBe(target.user)
      switch (req.functionName) {
        case 'ADDRESSES_PROVIDER': return poolProvider
        case 'getPool': return current
        case 'getReserveData': return [...Array(8), reserve]
        default: throw Error('Unexpected preview dependency')
      }
    },
  } as unknown as PublicClient)
  const recover = (current: Address, reserve: Address) => verifiedPoolAsset(client(current, reserve), 1, 'aave', pool, asset, target.user)
  await expect(recover(pool, aToken)).resolves.toEqual({ pool, asset })
  await expect(recover(asset, aToken)).rejects.toThrow(/Pool mismatch/)
  await expect(recover(pool, zeroAddress)).rejects.toThrow(/Unknown reserve/)
  const onGnosis = (address: Address) => verifiedPoolAsset(client(pool, aToken, address), 100, 'aave', pool, asset, target.user)
  await expect(onGnosis('0x36616cf17557639614c1cdDb356b1B83fc0B2132')).resolves.toEqual({ pool, asset })
  await expect(onGnosis(provider)).rejects.toThrow(/Unverified Pool provider/)
})
