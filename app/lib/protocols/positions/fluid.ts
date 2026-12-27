import { parseAbi, type Address, type ContractFunctionReturnType } from 'viem'
import { getBlockNumber, readContract } from 'wagmi/actions'
import { z } from 'zod'
import type { Balance, Discovery } from '@/lib/dashboard/other'
import { fetchFluidVaults, FLUID_API, fluidHealth, fluidSide } from '../fluid'
import { address, decimals, parseEach, uint } from '../parse'
import { batch, type Context } from './shared'

// https://github.com/Instadapp/fluid-contracts-public/blob/main/deployments/deployments.md (VaultResolver).
export const resolver: Record<number, Address> = {
  1: '0x6943Ed9E53e3713Bf24a92016984254311772F1A',
  56: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
  137: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
  8453: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
  9745: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
  42161: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
}
// Static prefix through Configs in the deployed VaultResolver ABI. Later fields vary by version.
// https://github.com/Instadapp/fluid-contracts-public/tree/main/contracts/periphery/resolvers/vault
export const fluidResolverAbi = parseAbi([
  'struct UserPosition { uint256 nftId; address owner; bool isLiquidated; bool isSupplyPosition; int256 tick; uint256 tickId; uint256 beforeSupply; uint256 beforeBorrow; uint256 beforeDustBorrow; uint256 supply; uint256 borrow; uint256 dustBorrow; }',
  'struct Tokens { address token0; address token1; }',
  'struct Constants { address liquidity; address factory; address operateImplementation; address adminImplementation; address secondaryImplementation; address deployer; address supply; address borrow; Tokens supplyToken; Tokens borrowToken; uint256 vaultId; uint256 vaultType; bytes32 supplyExchangePriceSlot; bytes32 borrowExchangePriceSlot; bytes32 userSupplySlot; bytes32 userBorrowSlot; }',
  'struct Configs { uint16 supplyRateMagnifier; uint16 borrowRateMagnifier; uint16 collateralFactor; uint16 liquidationThreshold; uint16 liquidationMaxLimit; uint16 withdrawalGap; uint16 liquidationPenalty; uint16 borrowFee; address oracle; uint256 oraclePriceOperate; uint256 oraclePriceLiquidate; address rebalancer; uint256 lastUpdateTimestamp; }',
  'struct Vault { address vault; bool isSmartCol; bool isSmartDebt; Constants constantVariables; Configs configs; }',
  'struct Limits { uint256 withdrawLimit; uint256 withdrawableUntilLimit; uint256 withdrawable; uint256 borrowLimit; uint256 borrowableUntilLimit; uint256 borrowable; uint256 utilizationLimit; uint256 minimumBorrowing; }',
  'struct FullVault { address vault; bool isSmartCol; bool isSmartDebt; Constants constantVariables; Configs configs; uint256[14] pricesAndRates; uint256[6] totals; Limits limits; }',
  'function getPositionDataRaw(address,uint256) view returns (uint256)',
  'function getTickDataRaw(address,int256) view returns (uint256)',
  'function getVaultEntireData(address) view returns (FullVault)',
  'function getVaultAddress(uint256) view returns (address)',
  'function vaultByNftId(uint256) view returns (address)',
  'function positionsNftIdOfUser(address) view returns (uint256[])',
  'function positionByNftId(uint256) view returns (UserPosition,Vault)',
])
type Position = ContractFunctionReturnType<typeof fluidResolverAbi, 'view', 'positionByNftId'>

export const oracleAbi = parseAbi(['function getExchangeRateLiquidate() view returns (uint256)'])

// VaultResolver falls back to the operate rate when the liquidation call reverts.
export function verifiedLiquidationRate(resolved: bigint, direct?: bigint) {
  return direct === resolved ? resolved : 0n
}

export async function fluidPositions(ctx: Context) {
  const { chainId, config, user, client } = ctx
  const abi = fluidResolverAbi
  const address = resolver[chainId]!
  const blockNumber = await getBlockNumber(config, { chainId, cacheTime: 0 })
  const ids = await readContract(config, { chainId, blockNumber, address, abi, functionName: 'positionsNftIdOfUser', args: [user] })
  const result: Discovery = { holdings: [] }
  if (!ids.length) return result
  const [positions, vaults] = await Promise.all([
    batch<Position>(ctx, ids.map((id) => ({ address, abi, functionName: 'positionByNftId', args: [id] })), blockNumber),
    client.fetchQuery({
      queryKey: ['fluid', 'vaults', chainId], queryFn: ({ signal }) => fetchFluidVaults(chainId, signal), staleTime: 60_000,
    }).catch(() => undefined),
  ])
  const oracles = [...new Set(positions.flatMap((p) => p?.[0].borrow ? [p[1].configs.oracle] : []))]
  const prices = await batch<bigint>(ctx, oracles.map((address) => ({
    address, abi: oracleAbi, functionName: 'getExchangeRateLiquidate',
  })), blockNumber)
  ids.forEach((id, i) => {
    const entry = positions[i]
    if (!entry || entry[0].nftId !== id || entry[0].owner.toLowerCase() !== user.toLowerCase()) {
      result.partial = true
      return
    }
    // fetchLatestPosition has already applied liquidation. The flag does not imply empty balances.
    const [p, { vault, configs }] = entry
    if (!p.supply && !p.borrow) return
    const v = vaults?.rows.find((v) => v.address.toLowerCase() === vault.toLowerCase())
    const balances: Balance[] = []
    const base = {
      marketKey: `fluid:${chainId}:${vault.toLowerCase()}`,
      href: v ? `/lend/fluid/${chainId}/${vault}` : undefined,
    }
    function add(side: 'Collateral' | 'Borrowed', raw: bigint) {
      const token = v && fluidSide(v, side === 'Collateral')
      if (raw) balances.push({
        ...base, side, asset: token?.address, logo: token && 'logo' in token ? token.logo : undefined, amount: token ? raw : null, decimals: token?.decimals ?? 0, symbol: token?.symbol ?? 'Unknown',
      })
    }
    add('Collateral', p.supply)
    add('Borrowed', p.borrow)
    const price = verifiedLiquidationRate(configs.oraclePriceLiquidate, prices[oracles.indexOf(configs.oracle)])
    const health = fluidHealth(p.supply, p.borrow, price, configs.liquidationThreshold)
    result.holdings.push({
      label: `Vault #${v?.id ?? '?'} · NFT #${id}${p.isLiquidated ? ' · Partially liquidated（已被部分清算）' : ''}`, balances, health,
      reason: !v ? 'Vault metadata unavailable' : p.borrow && !price ? 'Liquidation price unavailable or inconsistent' : undefined,
    })
  })
  return result
}

const fPosition = z.object({
  token: z.object({ address, symbol: z.string(), asset: z.object({ address: address.optional(), logoUrl: z.string().nullish(), symbol: z.string(), decimals }) }),
  totalShares: uint, totalUnderlyingAssets: uint,
})
export async function fluidDeposits({ user, chainId, signal }: Context): Promise<Discovery> {
  const response = await fetch(`${FLUID_API}/v2/lending/${chainId}/users/${user}/positions`, { signal })
  if (!response.ok) throw new Error(`Fluid lending API ${response.status}`)
  const { data } = z.object({ data: z.array(z.unknown()) }).parse(await response.json())
  const rows = parseEach(fPosition, data)
  return {
    partial: rows.length !== data.length,
    // Totals include staked fTokens. underlyingBalance is the wallet balance, not the deposit.
    holdings: rows.filter((p) => BigInt(p.totalShares) > 0n).map(({ token, totalUnderlyingAssets }) => ({
      label: token.symbol, balances: [{
        side: 'Deposited', asset: token.asset.address, logo: token.asset.logoUrl ?? undefined, symbol: token.asset.symbol, decimals: token.asset.decimals, amount: BigInt(totalUnderlyingAssets),
        depositKey: `fluid:${chainId}:${token.address.toLowerCase()}`, href: `/earn/fluid/${chainId}/${token.address}`,
      }],
    })),
  }
}
