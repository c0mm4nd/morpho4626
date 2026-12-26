import { getAddress, parseAbi, type Address } from 'viem'
import { z } from 'zod'
import type { Discovery, Holding } from '@/lib/dashboard/other'
import { EULER_API } from '../euler'
import { address, parseEach, uint } from '../parse'
import { batch, metadata, type Context } from './shared'

// https://docs.euler.finance/build/contract-addresses/ → euler-xyz/euler-interfaces
// addresses/{chainId}/LensAddresses.json and abis/AccountLens.json.
const lens: Record<number, Address> = {
  1: '0x2C5C13e4600AAbf77c1FdaA7b63d2D654DdFf7C5',
  56: '0xBA3008Ea4689cc53FCCa933b6C5fe92f91E56A7e',
  130: '0x3526f46Ee68B02AA5d893Ac72C82e53825cF2b26',
  143: '0xA9544d7bD6788c519c1346310A2569bC6C57b245',
  8453: '0x2C29f22D33823D69a8dA9F711B10F58bdDFd4c05',
  42161: '0x5E3AedDd85E95d8B3f6A903B2941CED2Cf7715E0',
}
const abi = parseAbi([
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
  chainId: z.number(), account: address, vault: address, asset: address, vaultType: z.string(),
  shares: uint.nullable(), assets: uint.nullable(), borrowed: uint.nullable(), isCollateral: z.boolean().nullable(),
})
const page = z.object({ data: z.array(z.unknown()), meta: z.object({ hasMore: z.boolean(), limit: z.number().int().positive() }) })

async function discover(user: Address, signal: AbortSignal, chainId?: number) {
  const incomplete = new Set<number>()
  let partial = false
  const positions = new Map<string, z.infer<typeof position>>()
  // V3 discovers the entire 19-byte EVC prefix. Preserve the actual account in every lens call.
  for (let offset = 0; ; ) {
    const response = await fetch(`${EULER_API}/accounts/${user}/positions?${chainId ? `chainId=${chainId}&` : ''}limit=50&offset=${offset}`, { signal })
    if (!response.ok) throw new Error(`Euler API ${response.status}`)
    const { data, meta } = page.parse(await response.json())
    const entries = parseEach(z.object({ chainId: z.number() }).passthrough(), data)
    if (entries.length !== data.length) partial = true
    const rows = parseEach(position, entries).filter((p) => (!chainId || p.chainId === chainId) && p.account.slice(0, 40).toLowerCase() === user.slice(0, 40).toLowerCase())
    if (rows.length !== entries.length) {
      for (const id of new Set(entries.map((p) => p.chainId))) {
        if (rows.filter((p) => p.chainId === id).length !== entries.filter((p) => p.chainId === id).length) incomplete.add(id)
      }
    }
    for (const p of rows) positions.set(`${p.chainId}:${p.account}:${p.vault}`.toLowerCase(), p)
    if (!meta.hasMore) break
    offset += meta.limit
    if (offset > 1000) {
      partial = true
      break
    }
  }
  return { rows: [...positions.values()], partial, incomplete: [...incomplete] }
}

export async function eulerPositions(ctx: Context): Promise<Discovery> {
  const { chainId, user, client, signal } = ctx
  // Share discovery across chains to avoid V3 rate limits. Retry the individual chain if the combined request fails.
  const response = await client.fetchQuery({
    queryKey: ['euler', 'account', user],
    queryFn: ({ signal }) => discover(user, signal),
    staleTime: 30_000, retry: false,
  }).catch(() => discover(user, signal, chainId))
  const result: Discovery = { holdings: [], partial: response.partial || response.incomplete.includes(chainId) }
  const rows = response.rows.filter((p) => p.chainId === chainId)
  const [infos, tokens] = await Promise.all([
    batch<Info>(ctx, rows.map((p) => ({ address: lens[chainId]!, abi, functionName: 'getVaultAccountInfo', args: [p.account, p.vault] }))),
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
    const base = { symbol, decimals: decimals ?? 0, marketKey: evk ? key : undefined }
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
  return result
}
