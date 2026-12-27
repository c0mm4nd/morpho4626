import { getAddress, parseAbi, type Address } from 'viem'
import { z } from 'zod'
import type { Discovery, Holding } from '@/lib/dashboard/other'
import { EULER_API } from '../euler'
import { address, collectPages, uint } from '../parse'
import { batch, metadata, type Context } from './shared'

// https://docs.euler.finance/build/contract-addresses/ → euler-xyz/euler-interfaces
// addresses/{chainId}/LensAddresses.json and abis/AccountLens.json.
export const lens: Record<number, Address> = {
  1: '0x2C5C13e4600AAbf77c1FdaA7b63d2D654DdFf7C5',
  56: '0xBA3008Ea4689cc53FCCa933b6C5fe92f91E56A7e',
  130: '0x3526f46Ee68B02AA5d893Ac72C82e53825cF2b26',
  143: '0xA9544d7bD6788c519c1346310A2569bC6C57b245',
  8453: '0x2C29f22D33823D69a8dA9F711B10F58bdDFd4c05',
  999: '0x27808A1Df554a88F841AEE2E43F63D60E9077152',
  9745: '0xDa953E614A12AB7b616e7376764EA898F338Fd74',
  43114: '0x1501B00d662A52c33060c42CF79F43f8E2123bAD',
  59144: '0xE666290499c652Cc2DDeE04BB52BD3E277587FD0',
  42161: '0x5E3AedDd85E95d8B3f6A903B2941CED2Cf7715E0',
}
export const accountLensAbi = parseAbi([
  'struct Liquidity { bool queryFailure; bytes reason; address account; address vault; address unit; int256 ttl; uint256 liabilityBorrow; uint256 liabilityLiquidation; uint256 collateralBorrow; uint256 collateralLiquidation; uint256 raw; address[] collaterals; uint256[] borrowing; uint256[] liquidation; uint256[] values; }',
  'struct Info { bool queryFailure; bytes reason; uint256 timestamp; address account; address vault; address asset; uint256 wallet; uint256 shares; uint256 assets; uint256 borrowed; uint256 allowance; uint256 permit; uint256 expiry; uint256 permit2; bool forward; bool isController; bool isCollateral; Liquidity liquidity; }',
  'function getVaultAccountInfo(address,address) view returns (Info)',
])
type Info = {
  queryFailure: boolean; account: Address; vault: Address; asset: Address
  shares: bigint; assets: bigint; borrowed: bigint; isCollateral: boolean; isController: boolean
  liquidity: { queryFailure: boolean; liabilityLiquidation: bigint; collateralLiquidation: bigint }
}
const position = z.object({
  chainId: z.number(), account: address, vault: address, asset: address, vaultType: z.enum(['evk', 'earn']),
  subAccount: z.object({ enabledControllers: z.array(address) }).nullish(),
  shares: uint.nullable(), assets: uint.nullable(), borrowed: uint.nullable(), isCollateral: z.boolean().nullable(),
})
const page = z.object({ data: z.array(z.unknown()), meta: z.object({
  hasMore: z.boolean(), limit: z.number().int().positive(),
  total: z.number().int().nonnegative().optional(), offset: z.number().int().nonnegative().optional(),
}) })

export async function discover(user: Address, signal: AbortSignal, chainId?: number) {
  // V3 discovers the entire 19-byte EVC prefix. Preserve the actual account in every lens call.
  const key = (p: { chainId: number; account: string; vault: string }) => `${p.chainId}:${p.account}:${p.vault}`.toLowerCase()
  const result = await collectPages(async (offset) => {
    const response = await fetch(`${EULER_API}/accounts/${user}/positions?${chainId ? `chainId=${chainId}&` : ''}limit=50&offset=${offset}`, { signal })
    if (!response.ok) throw new Error(`Euler API ${response.status}`)
    return page.parse(await response.json())
  }, position.refine((p) => (!chainId || p.chainId === chainId) && p.account.slice(0, 40).toLowerCase() === user.slice(0, 40).toLowerCase()), key, 50, 21)
  // Account pages normally omit total. Even a plausible last page may be missing a controller.
  const found = new Set(result.rows.filter((p) => p.vaultType === 'evk').map(key))
  const incomplete = result.rows.filter((p) => p.subAccount?.enabledControllers.some((vault) => !found.has(key({ ...p, vault }))))
  return { ...result, incomplete: incomplete.map((p) => p.chainId) }
}

export async function eulerPositions(ctx: Context): Promise<Discovery> {
  const { chainId, user, client, signal } = ctx
  // Share discovery across chains to avoid V3 rate limits. Retry the individual chain if the combined request fails.
  const response = await client.fetchQuery({
    queryKey: ['euler', 'account', user],
    queryFn: ({ signal }) => discover(user, signal),
    staleTime: 30_000, retry: false,
  }).catch(() => discover(user, signal, chainId))
  const incomplete = response.partial || response.incomplete.includes(chainId)
  const result: Discovery = { holdings: [], partial: incomplete }
  const rows = response.rows.filter((p) => p.chainId === chainId)
  const [infos, tokens] = await Promise.all([
    batch<Info>(ctx, rows.map((p) => ({ address: lens[chainId]!, abi: accountLensAbi, functionName: 'getVaultAccountInfo', args: [p.account, p.vault] }))),
    metadata(ctx, rows.map((p) => getAddress(p.asset))),
  ])
  const accounts = new Map<string, Holding>()
  rows.forEach((p, i) => {
    const account = getAddress(p.account)
    const data = infos[i]
    const info = data && !data.queryFailure && data.account === account && data.vault === getAddress(p.vault) && data.asset === getAddress(p.asset) ? data : undefined
    const { symbol, decimals } = tokens[i]!
    const evk = p.vaultType === 'evk'
    if (!info && evk) result.partial = true
    const holding: Holding = accounts.get(account) ?? { label: account, balances: [] }
    const key = `euler:${chainId}:${p.vault.toLowerCase()}`
    const base = { asset: p.asset, symbol, decimals: decimals ?? 0, marketKey: evk ? key : undefined }
    // V3 and AccountLens amounts use underlying asset integers. Never substitute shares for assets.
    const shares = info?.shares ?? (p.shares != null ? BigInt(p.shares) : null)
    if (shares == null) result.partial = true
    if (shares) {
      const assets = info?.assets ?? (p.assets != null ? BigInt(p.assets) : null)
      holding.balances.push({
        ...base, side: (info?.isCollateral ?? p.isCollateral) ? 'Collateral' : 'Deposited',
        amount: decimals == null ? null : assets, depositKey: key, href: `/earn/euler/${chainId}/${p.vault}`,
      })
    }
    const borrowed = info?.borrowed ?? (p.borrowed != null ? BigInt(p.borrowed) : null)
    if (evk && borrowed !== 0n) {
      holding.balances.push({ ...base, side: 'Borrowed', amount: decimals == null ? null : borrowed, href: `/lend/euler/${chainId}/${p.vault}` })
      const l = info?.liquidity
      if (info?.isController && l && !l.queryFailure && l.liabilityLiquidation) {
        holding.health = l.collateralLiquidation * 10n ** 18n / l.liabilityLiquidation
      } else holding.reason = 'AccountLens liquidation values unavailable'
    }
    if (!info && evk) holding.reason = 'AccountLens unavailable · API snapshot only'
    if (holding.balances.length) accounts.set(account, holding)
  })
  result.holdings = [...accounts.values()]
  if (incomplete) {
    for (const h of result.holdings) {
      h.health = undefined
      h.reason = 'Incomplete account discovery'
    }
  }
  return result
}
