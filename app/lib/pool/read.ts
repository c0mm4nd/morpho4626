import { erc20Abi, isAddressEqual, parseAbi, zeroAddress, type Address, type PublicClient } from 'viem'
import { SPARKLEND } from '@/lib/protocols/spark'
import { latestBlock } from '@/lib/tx/guarded'
import { accountData, balance, min, pendingTreasury, reserveConfig } from './math'
import type { PoolState } from './actions'

// POOL_ADDRESSES_PROVIDER from @aave-dao/aave-address-book 5.4.1, src/AaveV3*.sol.
// A self-reported provider alone would allow an arbitrary Pool to vouch for itself.
const providers: Record<number, Address[]> = {
  1: [
    '0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e', '0xcfBf336fe147D643B9Cb705648500e101504B16d',
    '0xeBa440B438Ad808101d1c451C1C5322c90BEFCdA', '0x5D39E06b825C1F2B80bf2756a73e28eFAA128ba0',
  ],
  10: ['0xa97684ead0e402dC232d5A977953DF7ECBaB3CDb'],
  56: ['0xff75B6da14FfbbfD355Daf7a2731456b3562Ba6D'],
  137: ['0xa97684ead0e402dC232d5A977953DF7ECBaB3CDb'],
  143: ['0x34793Fb9935F7bB5E5aE920fb963F39063E7A615'],
  196: ['0xdFf435BCcf782f11187D3a4454d96702eD78e092'],
  8453: ['0xe20fCBdBfFC4Dd138cE8b2E6FBb6CB49777ad64D'],
  42161: ['0xa97684ead0e402dC232d5A977953DF7ECBaB3CDb'],
  // Additional Aave deployments for allowance recovery during directory outages.
  100: ['0x36616cf17557639614c1cdDb356b1B83fc0B2132'],
  146: ['0x5C2e738F6E27bCE0F7558051Bf90605dD6176900'],
  324: ['0x2A3948BB219D6B2Fa83D64100006391a96bE6cb7'],
  1088: ['0xB9FABd7500B2C6781c35Dd48d54f81fc2299D7AF'],
  1868: ['0x82405D1a189bd6cE4667809C35B37fBE136A4c5B'],
  4326: ['0x46Dcd5F4600319b02649Fd76B55aA6c1035CA478'],
  5000: ['0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f'],
  9745: ['0x061D8e131F26512348ee5FA42e2DF1bA9d6505E9'],
  42220: ['0x9F7Cf9417D5251C59fE94fB9147feEe1aAd9Cea5'],
  43114: ['0xa97684ead0e402dC232d5A977953DF7ECBaB3CDb'],
  57073: ['0x4172E6aAEC070ACB31aaCE343A58c93E4C70f44D'],
  59144: ['0x89502c3731F69DDC95B65753708A07F8Cd0373F4'],
  534352: ['0x69850D0B276776781C063771b161bd8894BCdD04'],
}
const abi = parseAbi([
  'function ADDRESSES_PROVIDER() view returns (address)',
  'function POOL_REVISION() view returns (uint256)',
  'function getPool() view returns (address)',
  'function getPriceOracle() view returns (address)',
  'function getAssetPrice(address) view returns (uint256)',
  'function getUserConfiguration(address) view returns (uint256)',
  'function getUserAccountData(address) view returns (uint256,uint256,uint256,uint256,uint256,uint256)',
  'function getUserEMode(address) view returns (uint256)',
  'function getEModeCategoryData(uint8) view returns ((uint16 ltv,uint16 threshold,uint16 bonus,address source,string label))',
  'function getEModeCategoryCollateralBitmap(uint8) view returns (uint128)',
  'function getEModeCategoryBorrowableBitmap(uint8) view returns (uint128)',
  'function getEModeCategoryLtvzeroBitmap(uint8) view returns (uint128)',
  'function getIsEModeCategoryIsolated(uint8) view returns (bool)',
  'function getReserveAddressById(uint16) view returns (address)',
  'function getReserveData(address) view returns (uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128)',
  'function getReserveNormalizedIncome(address) view returns (uint256)',
  'function getReserveNormalizedVariableDebt(address) view returns (uint256)',
  'function getVirtualUnderlyingBalance(address) view returns (uint128)',
  'function scaledBalanceOf(address) view returns (uint256)',
  'function scaledTotalSupply() view returns (uint256)',
])

export type PoolTarget = {
  protocol: 'aave' | 'spark'; chainId: number; user: Address; pool: Address; asset: Address; decimals: number; aToken?: Address
}
const bit = (map: bigint, id: number) => !!(map & (1n << BigInt(id)))

async function verifiedProvider(client: PublicClient, chainId: number, protocol: PoolTarget['protocol'], pool: Address, blockNumber?: bigint, account?: Address) {
  if (protocol === 'spark') {
    const provider = SPARKLEND[chainId]?.provider
    if (!provider) throw new Error('Unverified Pool provider.')
    return provider
  }
  const provider = await client.readContract({ address: pool, abi, blockNumber, account, functionName: 'ADDRESSES_PROVIDER' })
  if (!providers[chainId]?.some(p => isAddressEqual(provider, p))) throw new Error('Unverified Pool provider.')
  return provider
}

export async function verifiedPoolAsset(client: PublicClient, chainId: number, protocol: PoolTarget['protocol'], pool: Address, asset: Address, account: Address) {
  // Specifying the caller keeps these reads out of viem's automatic Multicall3 batch.
  const provider = await verifiedProvider(client, chainId, protocol, pool, undefined, account)
  const current = await client.readContract({ address: provider, abi, account, functionName: 'getPool' })
  if (!isAddressEqual(current, pool)) throw new Error('Pool mismatch.')
  const reserve = await client.readContract({ address: pool, abi, account, functionName: 'getReserveData', args: [asset] })
  if (reserve[8] === zeroAddress) throw new Error('Unknown reserve.')
  return { pool, asset }
}

export async function readPool(client: PublicClient, target: PoolTarget, at?: bigint) {
  const { user, asset, protocol, chainId } = target
  const blockNumber = at ?? await latestBlock(client)
  const options = { blockNumber, allowFailure: false } as const
  const spark = protocol === 'spark'
  const provider = await verifiedProvider(client, chainId, protocol, target.pool, blockNumber)
  const [pool, oracle] = await client.multicall({ ...options, contracts: [
    { address: provider, abi, functionName: 'getPool' },
    { address: provider, abi, functionName: 'getPriceOracle' },
  ] })
  if (!isAddressEqual(pool, target.pool) || oracle === zeroAddress) throw new Error('Pool or oracle mismatch. Refresh the listing.')
  const base = { address: pool, abi }
  const [revision, flags, account, category, wallet, decimals, allowance] = await client.multicall({ ...options, contracts: [
    { ...base, functionName: 'POOL_REVISION' },
    { ...base, functionName: 'getUserConfiguration', args: [user] },
    { ...base, functionName: 'getUserAccountData', args: [user] },
    { ...base, functionName: 'getUserEMode', args: [user] },
    { address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
    { address: asset, abi: erc20Abi, functionName: 'decimals' },
    { address: asset, abi: erc20Abi, functionName: 'allowance', args: [user, pool] },
  ] })
  if (target.decimals !== decimals) throw new Error('Reserve decimals mismatch.')
  const modern = !spark && revision >= 9n
  // These revisions were checked against the deployed Pools. Do not infer
  // isolation semantics from the interest rounding version.
  const isolation = spark && revision === 4n ? 'legacy' : !spark && revision === 12n ? 'removed' : 'unknown'
  const mode = Number(category)
  const modeRead = { ...base, blockNumber, args: [mode] } as const
  const ids = Array.from({ length: 128 }, (_, i) => i).filter(i => bit(flags, 2 * i) || bit(flags, 2 * i + 1))
  const [assets, emode, collateralMap, borrowMap, zeroMap, isolated] = await Promise.all([
    client.multicall({ ...options, contracts: ids.map(id => ({ ...base, functionName: 'getReserveAddressById', args: [id] } as const)) }),
    mode ? client.readContract({ ...modeRead, functionName: 'getEModeCategoryData' }) : undefined,
    mode && !spark ? client.readContract({ ...modeRead, functionName: 'getEModeCategoryCollateralBitmap' }) : 0n,
    mode && !spark ? client.readContract({ ...modeRead, functionName: 'getEModeCategoryBorrowableBitmap' }) : 0n,
    mode && !spark && revision >= 10n ? client.readContract({ ...modeRead, functionName: 'getEModeCategoryLtvzeroBitmap' }) : 0n,
    mode && !spark && revision >= 11n ? client.readContract({ ...modeRead, functionName: 'getIsEModeCategoryIsolated' }) : false,
  ])
  // Only the selected reserve and the user's enabled collateral / outstanding debts
  // contribute. Use ids from the bitmap, never indices into a compacted reserve list.
  const tokens = [asset, ...assets.filter(a => !isAddressEqual(a, asset))]
  const reserves = await client.multicall({ ...options, contracts: tokens.map(a => ({
    ...base, functionName: 'getReserveData', args: [a],
  } as const)) })
  const positions = await Promise.all(reserves.map(async (data, i) => {
    const [config, , , previousDebtIndex, , , , id, aToken, stable, variable, , treasury, , isolationDebt] = data
    const token = tokens[i]!
    const r = reserveConfig(config)
    if (isolation === 'removed') {
      r.ceiling = 0n
      r.siloed = r.borrowInIsolation = false
    }
    if (aToken === zeroAddress || (!i && (r.unit !== 10n ** BigInt(decimals) || (target.aToken && !isAddressEqual(target.aToken, aToken))))) {
      throw new Error('Reserve does not match the listing.')
    }
    const inMode = mode !== 0 && (spark ? r.category === mode : bit(collateralMap, id))
    const modeBorrowable = spark ? r.category === mode : bit(borrowMap, id)
    if (emode && inMode) {
      r.threshold = BigInt(emode.threshold)
      r.ltv = bit(zeroMap, id) || (revision < 10n && !r.ltv) ? 0n : BigInt(emode.ltv)
    } else if (isolated) r.ltv = 0n
    const source = spark && inMode && emode?.source && emode.source !== zeroAddress ? emode.source : token
    const [price, scaledSupply, scaledDebt, supplyIndex, debtIndex] = await client.multicall({ ...options, contracts: [
      { address: oracle, abi, functionName: 'getAssetPrice', args: [source] },
      { address: aToken, abi, functionName: 'scaledBalanceOf', args: [user] },
      { address: variable, abi, functionName: 'scaledBalanceOf', args: [user] },
      { ...base, functionName: 'getReserveNormalizedIncome', args: [token] },
      { ...base, functionName: 'getReserveNormalizedVariableDebt', args: [token] },
    ] })
    if (!price || !supplyIndex || !debtIndex) throw new Error('Missing reserve price or index.')
    const stableDebt = spark ? await client.readContract({ address: stable, abi: erc20Abi, blockNumber, functionName: 'balanceOf', args: [user] }) : 0n
    return {
      ...r, token, variableRate: data[4], collateral: bit(flags, id * 2 + 1), modeBorrowable, isolationDebt, price, stableDebt,
      supplied: balance(scaledSupply, supplyIndex, modern, false), debt: balance(scaledDebt, debtIndex, modern, true),
      aToken, variable, stable, treasury, previousDebtIndex, scaledSupply, scaledDebt, supplyIndex, debtIndex,
    }
  }))
  const reserve = positions[0]!
  const { aToken, variable, stable, scaledSupply, scaledDebt, supplyIndex, debtIndex } = reserve
  const [collateral, debt, available, threshold, ltv, health] = account
  const local = accountData(positions, modern)
  if (local.collateral !== collateral || local.debt !== debt || local.threshold !== threshold || local.ltv !== ltv || local.health !== health) {
    throw new Error('Account calculation differs from the Pool. Execution disabled.')
  }
  const [[supply, totalScaledDebt, cash], virtual, stableTotal] = await Promise.all([
    client.multicall({ ...options, contracts: [
      { address: aToken, abi, functionName: 'scaledTotalSupply' },
      { address: variable, abi, functionName: 'scaledTotalSupply' },
      { address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [aToken] },
    ] }),
    modern ? client.readContract({ ...base, blockNumber, functionName: 'getVirtualUnderlyingBalance', args: [asset] }) : undefined,
    spark ? client.readContract({ blockNumber, address: stable, abi: erc20Abi, functionName: 'totalSupply' }) : 0n,
  ])
  const pending = pendingTreasury(totalScaledDebt, reserve.previousDebtIndex, debtIndex, supplyIndex, reserve.factor, modern)
  return {
    user, pool, asset, wallet, allowance, isolation, modern, mode, reserve, others: positions.slice(1), health, available, liquidity: min(cash, virtual ?? cash),
    supplyIndex, debtIndex, scaledSupply, scaledDebt, totalScaledSupply: supply + reserve.treasury + pending, totalScaledDebt, stableTotal,
  } satisfies PoolState
}
