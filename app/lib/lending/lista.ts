import { AccrualPosition, MarketUtils } from '@morpho-org/blue-sdk'
import { parseAbi, zeroAddress, type Address, type Hex, type PublicClient } from 'viem'
import { maxAmount, planMarketAction } from '../blue/marketActions'
import { MOOLAH } from '../protocols/lista'
import { moolahAbi } from '../protocols/positions/lista'
import type { LendingRow } from '../protocols/types'
import { latestBlock } from '../tx/guarded'
import { approve, deny, readToken, repaymentBudget, reportFill, risk, type Input, type MarketState, type Plan, type Token } from './common'

const abi = [...moolahAbi, ...parseAbi([
  'function paused() view returns (bool)',
  'function isWhiteList(bytes32,address) view returns (bool)',
  'function vaultBlacklist(address) view returns (bool)',
  'function providers(bytes32,address) view returns (address)',
])] as const

type State = {
  position: AccrualPosition; loan: Token; collateral: Token; minimum: bigint
  allowed: boolean; blacklisted: boolean; provider: Address
}

export function listaRestriction(paused: boolean, broker: Address, fixed: boolean) {
  if (paused) return 'Moolah is paused.'
  if (fixed) return 'Fixed-term loans require a separate broker flow. Read-only.'
  if (broker !== zeroAddress) return 'Broker market. Direct operations cannot account for broker debt. Read-only.'
}

export function planLista(s: State, input: Input, confirmed?: Plan): Plan {
  const { loan, collateral, minimum, position: p } = s
  const { action, full } = input
  if (!s.allowed && ['supply', 'supplyCollateral', 'borrow'].includes(action)) return deny('Wallet is outside the Moolah whitelist.')
  if (s.blacklisted && action === 'supply') return deny('Direct supply disabled for this wallet. Use a Lista vault.')
  if (s.provider !== zeroAddress && (action === 'supplyCollateral' || action === 'withdrawCollateral')) {
    return deny('This collateral requires a Lista provider. Direct collateral transfers disabled.')
  }
  const amount = full && action === 'repay' ? p.borrowAssets : full && action === 'withdraw' ? p.supplyAssets : input.amount
  const { steps, next, error, borrow } = planMarketAction({ action, position: p, user: p.user, morpho: loan.spender, amount,
    isMax: full, loanBalance: loan.balance, collateralBalance: collateral.balance })
  if (!next || error) return deny(error ?? 'Enter a positive amount.')
  // Moolah checks assets rounded DOWN after updating both market totals and position shares.
  if ((action === 'borrow' || action === 'repay') && next.borrowShares &&
      next.market.toBorrowAssets(next.borrowShares, 'Down') < minimum) return deny('Remaining debt below minLoan. Repay in full or change the amount.')
  if (action === 'supply' && (!next.supplyShares || next.supplyAssets < minimum)) return deny('Supply below minLoan.')
  const all = full && action === 'repay'
  const budget = all ? repaymentBudget(amount, loan.balance, confirmed) : undefined
  if (budget != null && budget < amount) return deny('Debt exceeds approved budget.')
  // Full repayments already include the shared Blue cleanup.
  if (budget != null) {
    if (steps[0]?.kind !== 'repayAll') return deny('Missing Max repayment.')
    steps[0].amount = budget
  }
  else if (action === 'repay') steps.push(approve(loan, 0n))
  reportFill(steps, action === 'withdrawCollateral' ? collateral : loan, p.user, input)
  return risk({ steps, borrow, health: next.healthFactor, budget, debtAfter: next.borrowAssets, repayCollateral: p.collateral, scaledPrincipal: p.borrowShares,
    collateralAfter: next.collateral, suppliedAfter: next.supplyAssets, repayAll: all ? amount : undefined,
    sharesReceived: action === 'supply' ? next.supplyShares - p.supplyShares : undefined,
    sharesSpent: action === 'withdraw' ? p.supplyShares - next.supplyShares : undefined,
    assetsReceived: ['borrow', 'withdraw', 'withdrawCollateral'].includes(action) ? amount : undefined })
}

export async function readLista(client: PublicClient, row: LendingRow, user: Address): Promise<MarketState> {
  const blockNumber = await latestBlock(client)
  const address = MOOLAH[row.chainId]!.moolah
  const id = row.key.split(':')[2] as Hex
  const base = { abi, address }
  const options = { blockNumber, allowFailure: false } as const
  const [params, state, position, paused, broker, allowed, blacklisted] = await client.multicall({ ...options, contracts: [
    { ...base, functionName: 'idToMarketParams', args: [id] },
    { ...base, functionName: 'market', args: [id] },
    { ...base, functionName: 'position', args: [id, user] },
    { ...base, functionName: 'paused' },
    { ...base, functionName: 'brokers', args: [id] },
    { ...base, functionName: 'isWhiteList', args: [id, user] },
    { ...base, functionName: 'vaultBlacklist', args: [user] },
  ] })
  const reason = listaRestriction(paused, broker, row.lista?.terms != null)
  if (reason) throw new Error(reason)
  const [loan, collateral, block, [price, minimum, provider], rate] = await Promise.all([
    readToken(client, blockNumber, user, params.loanToken, address, row.loan),
    readToken(client, blockNumber, user, params.collateralToken, address, row.collateral),
    client.getBlock({ blockNumber }),
    client.multicall({ ...options, contracts: [
      { ...base, functionName: 'getPrice', args: [params] },
      { ...base, functionName: 'minLoan', args: [params] },
      { ...base, functionName: 'providers', args: [id, params.collateralToken] },
    ] }),
    params.irm === zeroAddress ? 0n : client.readContract({ blockNumber, address: params.irm, abi, functionName: 'borrowRateView', args: [params, state] }),
  ])
  const [totalSupplyAssets, totalSupplyShares, totalBorrowAssets, totalBorrowShares, lastUpdate, fee] = state
  if (!price || !lastUpdate || block.timestamp < lastUpdate) throw new Error('Invalid oracle price or market state.')
  const { interest, feeShares } = MarketUtils.getAccruedInterest(rate, { totalSupplyAssets, totalSupplyShares, totalBorrowAssets, fee }, block.timestamp - lastUpdate)
  const [supplyShares, borrowShares, deposited] = position
  const p = new AccrualPosition({ user, supplyShares, borrowShares, collateral: deposited }, {
    params, price, totalSupplyAssets: totalSupplyAssets + interest, totalSupplyShares: totalSupplyShares + feeShares,
    totalBorrowAssets: totalBorrowAssets + interest, totalBorrowShares, lastUpdate: block.timestamp, fee,
  })
  if (p.market.params.id.toLowerCase() !== id.toLowerCase()) throw new Error('Market parameters do not match this id.')
  return { blockNumber, loan, collateral, minimum, debt: p.borrowAssets, deposited, supplied: p.supplyAssets, health: p.healthFactor!,
    max: { borrow: maxAmount('borrow', p), withdraw: maxAmount('withdraw', p), withdrawCollateral: maxAmount('withdrawCollateral', p) },
    description: provider !== zeroAddress ? 'Collateral changes require the official Lista provider.' : undefined,
    quote: async (input, confirmed) => planLista({ loan, collateral, minimum, position: p, allowed, blacklisted, provider }, input, confirmed) }
}
