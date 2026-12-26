import { AccrualPosition, MarketUtils } from '@morpho-org/blue-sdk'
import { parseAbi, zeroAddress, type Address, type Hex } from 'viem'
import { getBlock } from 'wagmi/actions'
import type { Balance, Discovery, Holding, Side } from '@/lib/dashboard/other'
import { fetchListed, MOOLAH } from '../lista'
import { batch, metadata, type Context } from './shared'

// lista-dao/moolah, src/moolah/Moolah.sol. minLoan returns loan base units, not minLoanValue (USD × 1e8).
export const moolahAbi = parseAbi([
  'struct Params { address loanToken; address collateralToken; address oracle; address irm; uint256 lltv; }',
  'function minLoan(Params) view returns (uint256)',
  'function position(bytes32,address) view returns (uint256,uint128,uint128)',
  'function market(bytes32) view returns (uint128,uint128,uint128,uint128,uint128,uint128)',
  'function idToMarketParams(bytes32) view returns (Params)',
  'function brokers(bytes32) view returns (address)',
  'function getPrice(Params) view returns (uint256)',
  'function borrowRateView(Params,(uint128,uint128,uint128,uint128,uint128,uint128)) view returns (uint256)',
])
type Params = { loanToken: Address; collateralToken: Address; oracle: Address; irm: Address; lltv: bigint }
type State = readonly [bigint, bigint, bigint, bigint, bigint, bigint]

export async function listaPositions(ctx: Context) {
  const { chainId, client, user } = ctx
  const { key, moolah: address } = MOOLAH[chainId]!
  const { rows: markets, partial } = await client.fetchQuery({
    queryKey: ['lista', 'listed', chainId],
    queryFn: ({ signal }) => fetchListed(key, signal), staleTime: 60_000,
  })
  const call = (functionName: string, ...args: unknown[]) => ({ address, abi: moolahAbi, functionName, args })
  const positions = await batch<readonly [bigint, bigint, bigint]>(ctx, markets.map((m) => call('position', m.id, user)))
  const result: Discovery = { holdings: [], partial: partial || positions.some((p) => !p) }
  const active = markets.flatMap(({ id }, i) => {
    const p = positions[i]
    return p?.some(Boolean) ? [{ id: id as Hex, supplyShares: p[0], borrowShares: p[1], collateral: p[2] }] : []
  })
  if (!active.length) return result
  const values = await batch<Params | State | Address>(ctx, active.flatMap(({ id }) => [
    call('idToMarketParams', id), call('market', id), call('brokers', id),
  ]))
  const blockRead = getBlock(ctx.config, { chainId }).catch(() => undefined)
  await Promise.all(active.map(async (p, i) => {
    const params = values[3 * i] as Params | undefined
    const state = values[3 * i + 1] as State | undefined
    const broker = values[3 * i + 2] as Address | undefined
    const balances: Balance[] = []
    const holding: Holding = { label: p.id.slice(0, 12), balances }
    result.holdings.push(holding)
    const base = { marketKey: `lista:${chainId}:${p.id.toLowerCase()}`, href: `/lend/lista/${chainId}/${p.id}` }
    function add(side: Side, exists: bigint): Balance | undefined {
      if (!exists) return
      const balance = { ...base, side, symbol: side === 'Collateral' ? 'Collateral asset' : 'Loan asset', decimals: 0, amount: null }
      balances.push(balance)
      return balance
    }
    const supplied = add('Supplied', p.supplyShares)
    const borrowed = add('Borrowed', p.borrowShares)
    const collateral = add('Collateral', p.collateral)
    if (!params || !state) {
      holding.reason = 'Market parameters or totals unavailable'
      return
    }
    const [tokens, reads, block] = await Promise.all([
      metadata(ctx, [params.loanToken, params.collateralToken]),
      // Lista oracles implement peek(token), not Blue price(). Moolah validates the pair and scales
      // their ratio to 1e36 loan base units per collateral base unit, as required by blue-sdk.
      batch<bigint>(ctx, [call('getPrice', params), { ...call('borrowRateView', params, state), address: params.irm }]),
      blockRead,
    ])
    const [price, rate] = reads
    const [totalSupplyAssets, totalSupplyShares, totalBorrowAssets, totalBorrowShares, lastUpdate, fee] = state
    const [l, c] = tokens
    if (collateral && c?.decimals != null) Object.assign(collateral, c, { amount: p.collateral })
    if (!borrowed && !supplied) return
    if (!block || block.timestamp < lastUpdate || (rate == null && params.irm !== zeroAddress)) {
      holding.reason = 'Interest accrual unavailable'
      return
    }
    // Use the market's own IRM (per-second WAD), never assume Morpho's AdaptiveCurve parameters.
    const { interest, feeShares } = MarketUtils.getAccruedInterest(rate ?? 0n,
      { totalSupplyAssets, totalSupplyShares, totalBorrowAssets, fee }, block.timestamp - lastUpdate)
    const position = new AccrualPosition({ user, ...p }, {
      params, totalSupplyAssets: totalSupplyAssets + interest, totalSupplyShares: totalSupplyShares + feeShares,
      totalBorrowAssets: totalBorrowAssets + interest, totalBorrowShares, lastUpdate: block.timestamp, fee, price,
    })
    if (supplied && l?.decimals != null) Object.assign(supplied, l, { amount: position.supplyAssets })
    if (borrowed) {
      if (broker !== zeroAddress) {
        holding.reason = broker ? 'Additional broker debt is not included in Moolah shares' : 'Broker status unavailable'
        return
      }
      if (l?.decimals != null) Object.assign(borrowed, l, { amount: position.borrowAssets })
      if (price) holding.health = position.healthFactor
      else holding.reason = 'Moolah could not quote this oracle pair'
    }
  }))
  return result
}
