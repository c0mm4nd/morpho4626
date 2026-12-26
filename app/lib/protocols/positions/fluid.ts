import { parseAbi, type Address } from 'viem'
import { readContract } from 'wagmi/actions'
import { z } from 'zod'
import type { Balance, Discovery } from '@/lib/dashboard/other'
import { fetchFluidVaults, FLUID_API, fluidHealth, fluidSide } from '../fluid'
import { address, decimals, parseEach, uint } from '../parse'
import { batch, type Context } from './shared'

// https://github.com/Instadapp/fluid-contracts-public/blob/main/deployments/deployments.md (VaultResolver).
const resolver: Record<number, Address> = {
  1: '0x6943Ed9E53e3713Bf24a92016984254311772F1A',
  56: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
  137: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
  8453: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
  42161: '0xA5C3E16523eeeDDcC34706b0E6bE88b4c6EA95cC',
}
// Only decode the static UserPosition prefix. The second struct contains version-dependent vault data.
const abi = parseAbi([
  'function positionsNftIdOfUser(address) view returns (uint256[])',
  'function vaultByNftId(uint256) view returns (address)',
  'function positionByNftId(uint256) view returns ((uint256 nftId,address owner,bool isLiquidated,bool isSupplyPosition,int256 tick,uint256 tickId,uint256 beforeSupply,uint256 beforeBorrow,uint256 beforeDustBorrow,uint256 supply,uint256 borrow,uint256 dustBorrow))',
])
type Position = { nftId: bigint; owner: Address; isLiquidated: boolean; supply: bigint; borrow: bigint }

export async function fluidPositions(ctx: Context) {
  const { chainId, config, user, client } = ctx
  const address = resolver[chainId]!
  const ids = await readContract(config, { chainId, address, abi, functionName: 'positionsNftIdOfUser', args: [user] })
  const result: Discovery = { holdings: [] }
  if (!ids.length) return result
  const [positions, vaults] = await Promise.all([
    batch<Position | Address>(ctx, ids.flatMap((id) => ['positionByNftId', 'vaultByNftId'].map((functionName) =>
      ({ address, abi, functionName, args: [id] })))),
    client.fetchQuery({
      queryKey: ['fluid', 'vaults', chainId], queryFn: ({ signal }) => fetchFluidVaults(chainId, signal), staleTime: 60_000,
    }).catch(() => undefined),
  ])
  ids.forEach((id, i) => {
    const p = positions[i * 2] as Position | undefined
    const vault = positions[i * 2 + 1] as Address | undefined
    if (!p || p.nftId !== id || p.owner.toLowerCase() !== user.toLowerCase()) {
      result.partial = true
      return
    }
    if (p.isLiquidated || (!p.supply && !p.borrow)) return
    const v = vaults?.rows.find((v) => v.address.toLowerCase() === vault?.toLowerCase())
    const balances: Balance[] = []
    const base = {
      marketKey: vault && `fluid:${chainId}:${vault.toLowerCase()}`,
      href: v ? `/lend/fluid/${chainId}/${vault}` : undefined,
    }
    function add(side: 'Collateral' | 'Borrowed', raw: bigint) {
      const token = v && fluidSide(v, side === 'Collateral')
      if (raw) balances.push({
        ...base, side, amount: token ? raw : null, decimals: token?.decimals ?? 0, symbol: token?.symbol ?? 'Unknown',
      })
    }
    add('Collateral', p.supply)
    add('Borrowed', p.borrow)
    const price = v?.oraclePriceLiquidate && BigInt(v.oraclePriceLiquidate)
    const health = v && price ? fluidHealth(p.supply, p.borrow, price, v.liquidationThreshold) : undefined
    result.holdings.push({
      label: `Vault #${v?.id ?? '?'} · NFT #${id}`, balances, health,
      reason: !v ? 'Vault metadata unavailable' : p.borrow && !price ? 'Liquidation price unavailable' : undefined,
    })
  })
  return result
}

const fPosition = z.object({
  token: z.object({ address, symbol: z.string(), asset: z.object({ symbol: z.string(), decimals }) }),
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
        side: 'Deposited', symbol: token.asset.symbol, decimals: token.asset.decimals, amount: BigInt(totalUnderlyingAssets),
        depositKey: `fluid:${chainId}:${token.address.toLowerCase()}`, href: `/earn/fluid/${chainId}/${token.address}`,
      }],
    })),
  }
}
