import { evmAddress } from '@aave/client'
import { userBorrows, userMarketState, userSupplies } from '@aave/client/actions'
import { parseAbi, parseUnits, type Address } from 'viem'
import { readContract } from 'wagmi/actions'
import { z } from 'zod'
import type { Balance, Discovery, Holding } from '@/lib/dashboard/other'
import { aaveClient, aaveMarketsQuery, aaveVenue } from '../aave'
import { address, decimals, parseEach, uint } from '../parse'
import { SPARKLEND, sparkPoolAbi } from '../spark'
import { batch, metadata, type Context } from './shared'

function reserve(protocol: 'aave' | 'spark', chainId: number, pool: string, asset: string) {
  return {
    asset, marketKey: `${protocol}:${chainId}:${pool.toLowerCase()}:${asset.toLowerCase()}`,
    href: `/lend/${protocol}/${chainId}/${pool}/${asset}`,
  }
}

const currency = z.object({ address, imageUrl: z.string().nullish(), symbol: z.string() })
const tokenAmount = z.object({ amount: z.object({ raw: uint, decimals }) })
const supplyRow = z.object({ currency, balance: tokenAmount, isCollateral: z.boolean() })
const borrowRow = z.object({ currency, debt: tokenAmount })

export async function aavePositions({ chainId, user, client }: Context): Promise<Discovery> {
  const { markets, partial: missing } = await client.fetchQuery(aaveMarketsQuery(chainId))
  const results = await Promise.allSettled(markets.map(async (market) => {
    const request = { user: evmAddress(user), markets: [{ address: market.address, chainId: market.chain.chainId }] }
    const [supply, borrow, state] = await Promise.allSettled([
      userSupplies(aaveClient(), request),
      userBorrows(aaveClient(), request),
      userMarketState(aaveClient(), { user: request.user, market: market.address, chainId: market.chain.chainId }),
    ])
    const supplies = supply.status === 'fulfilled' && supply.value.isOk() ? supply.value.value : undefined
    const borrows = borrow.status === 'fulfilled' && borrow.value.isOk() ? borrow.value.value : undefined
    const account = state.status === 'fulfilled' && state.value.isOk() ? state.value.value : undefined
    const balances: Balance[] = []
    const supplied = parseEach(supplyRow, supplies ?? [])
    const borrowed = parseEach(borrowRow, borrows ?? [])
    for (const p of supplied) {
      const amount = BigInt(p.balance.amount.raw)
      if (!amount) continue
      const token = market.supplyReserves.find((r) => r.underlyingToken.address.toLowerCase() === p.currency.address.toLowerCase())?.aToken
      balances.push({
        ...reserve('aave', chainId, market.address, p.currency.address),
        depositKey: token && `aave:${chainId}:${token.address.toLowerCase()}`,
        side: p.isCollateral ? 'Collateral' : 'Supplied', amount, decimals: p.balance.amount.decimals, symbol: p.currency.symbol, logo: p.currency.imageUrl ?? undefined,
      })
    }
    for (const p of borrowed) {
      const amount = BigInt(p.debt.amount.raw)
      if (amount) balances.push({
        ...reserve('aave', chainId, market.address, p.currency.address),
        side: 'Borrowed', amount, decimals: p.debt.amount.decimals, symbol: p.currency.symbol, logo: p.currency.imageUrl ?? undefined,
      })
    }
    // AaveKit returns health as a decimal ratio, amounts as raw token integers.
    const health = account?.healthFactor == null ? undefined : parseUnits(account.healthFactor, 18)
    const partial = supplies?.length !== supplied.length || borrows?.length !== borrowed.length || !account
      || (Number(account.totalDebtBase) > 0 && !balances.some((b) => b.side === 'Borrowed'))
    const holding: Holding = { label: aaveVenue(market.name), balances, health }
    return { holding, partial }
  }))
  return {
    holdings: results.flatMap((r) => r.status === 'fulfilled' && r.value.holding.balances.length ? [r.value.holding] : []),
    partial: missing || results.some((r) => r.status === 'rejected' || r.value.partial),
  }
}

const userAbi = parseAbi([
  'function getUserAccountData(address) view returns (uint256,uint256,uint256,uint256,uint256,uint256)',
  'function getUserReserveData(address,address) view returns (uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint40,bool)',
])

export async function sparkPositions(ctx: Context): Promise<Discovery> {
  const { chainId, user, config } = ctx
  const { pool, dataProvider } = SPARKLEND[chainId]!
  const assets = await readContract(config, { chainId, abi: sparkPoolAbi, address: pool, functionName: 'getReservesList' })
  type Account = readonly [bigint, bigint, bigint, bigint, bigint, bigint]
  type Reserve = readonly [bigint, bigint, bigint, bigint, bigint, bigint, bigint, number, boolean]
  const [account, ...reserves] = await batch<Account | Reserve>(ctx, [
    { address: pool, abi: userAbi, functionName: 'getUserAccountData', args: [user] },
    ...assets.map((asset) => ({ address: dataProvider, abi: userAbi, functionName: 'getUserReserveData', args: [asset, user] })),
  ])
  const active = assets.flatMap((asset: Address, i) => {
    const data = reserves[i]
    if (!data || data.length !== 9) return []
    // Current aToken, stable debt and variable debt are in underlying token base units.
    const supplied = data[0]!
    const borrowed = data[1]! + data[2]!
    return supplied || borrowed ? [{ asset, supplied, borrowed, collateral: !!data[8] }] : []
  })
  const tokens = await metadata(ctx, active.map((v) => v.asset))
  const balances: Balance[] = []
  active.forEach(({ asset, supplied, borrowed, collateral }, i) => {
    const { symbol, decimals } = tokens[i]!
    const base = { ...reserve('spark', chainId, pool, asset), symbol, decimals: decimals ?? 0 }
    if (supplied) balances.push({ ...base, side: collateral ? 'Collateral' : 'Supplied', amount: decimals == null ? null : supplied })
    if (borrowed) balances.push({ ...base, side: 'Borrowed', amount: decimals == null ? null : borrowed })
  })
  return {
    holdings: balances.length ? [{ label: 'SparkLend', balances, health: account?.[1] ? account[5] : undefined }] : [],
    partial: !account || reserves.some((v) => !v) || (!!account[1] && !active.some((v) => v.borrowed)),
  }
}
