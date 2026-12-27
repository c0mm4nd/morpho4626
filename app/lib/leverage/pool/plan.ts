import { maxUint256, type PublicClient } from 'viem'
import { latestBlock } from '../../tx/guarded'
import { debtLimit, lossBudget } from '../../tx/outcomes'
import { checkRefresh, checkRisk } from '../execution'
import { project } from './project'
import { simulatePool } from './receipt'
import { directCalls, flashCalls, markets, path, quoter, usdc, weth, type PoolPlan, type PoolRequest } from './route'
import { abi, readPair } from './state'

export function validateRequest(r: PoolRequest) {
  if (!r.atomic && (r.protocol !== 'aave' || r.direction !== 'partial')) {
    throw Error('An existing atomic wallet is required. Only Aave partial repayment has a verified EOA adapter.')
  }
  if (!Number.isInteger(r.minutes) || r.minutes < 1 || r.minutes > 30 || r.slippageBps < 0n || r.slippageBps >= 10000n) {
    throw Error('Use a 1–30 minute deadline and 0–9999 bps slippage.')
  }
  if ([r.sell, r.seed, r.principal, r.repayCap].some(n => n < 0n || n >= maxUint256) ||
      (r.direction === 'open' ? !r.principal || r.sell || r.repayCap :
        r.seed || r.principal || (r.direction === 'partial' ? !r.sell || !r.repayCap : r.sell || r.repayCap))) {
    throw Error('Invalid amounts for this operation.')
  }
}

export async function buildPool(client: PublicClient, req: PoolRequest, base?: PoolPlan): Promise<PoolPlan> {
  validateRequest(req)
  const { protocol, user, atomic, direction, limits, minutes, slippageBps, principal, seed } = req
  const block = await latestBlock(client)
  const state = await readPair(client, block, req)
  if (base && base.poolSnapshot !== state.poolSnapshot) throw Error('Position changed. Review a new preview.')
  const { c, d, poolSnapshot, currentGrants } = state
  const open = direction === 'open', exit = direction === 'exit'
  const repayCap = exit ? base?.inputs.repayCap ?? debtLimit(d.reserve.debt) : req.repayCap
  if (!open && (!d.reserve.debt || (exit && d.reserve.debt > repayCap))) throw Error('Missing USDC debt or debt above budget.')
  const price = async (amount: bigint, reverse = false) => (await client.simulateContract({
    address: quoter, blockNumber: block, abi, functionName: reverse ? 'quoteExactOutput' : 'quoteExactInput',
    args: [path(reverse || open), amount],
  })).result
  // V3 exact-output consumes a reversed path. Freeze the minimum sale on
  // confirmation and validate it again with an exact-input quote.
  const sell = open ? principal : exit ? base?.inputs.sell ?? await price(repayCap, true) : req.sell
  const live = await price(sell)
  const minimum = live - lossBudget(live, slippageBps > 1n ? 1n : slippageBps)
  const quote = base?.quote ?? { output: live, minimum: minimum < repayCap ? repayCap : minimum, slippageBps,
    deadline: BigInt(Math.floor(Date.now() / 1000) + minutes * 60) }
  if (!sell || !live || live < quote.minimum || slippageBps !== quote.slippageBps || quote.deadline * 1000n <= BigInt(Date.now())) {
    throw Error('Insufficient output, changed slippage or expired quote. Review the sale and repayment cap.')
  }
  const inputs = { seed, principal, sell, repayCap }
  const trade = { user, protocol, direction, inputs, quote }
  const outcome = project(state, req, inputs, { ...quote, output: live }, base ? debtLimit(base.before.debt) : undefined)
  if (base && outcome.warnings.some(w => !base.warnings.includes(w))) throw Error('New rounding warning. Review the preview.')
  const plan: PoolPlan = {
    ...trade, ...outcome, ...(atomic ? { protocol, atomicRequired: true } : { protocol: 'aave', atomicRequired: false }),
    ...(atomic ? directCalls(trade, currentGrants) : flashCalls(trade)),
    chainId: 1, market: markets[protocol].pool, receiver: user, assets: [weth, usdc], limits, block,
    scaledSupply: c.scaledSupply, scaledDebt: d.scaledDebt, rate: d.reserve.variableRate,
    poolSnapshot, currentGrants, budget: repayCap, exitProof: exit ? 'repayMax' : undefined,
    fees: { rate: open ? d.reserve.variableRate : 0n, borrow: 0n, flash: 0n, route: (sell + 1999n) / 2000n },
    funded: atomic || currentGrants[0] === sell,
  }
  checkRisk(plan)
  if (base) {
    checkRefresh(base, plan)
    if (atomic && String(currentGrants) !== String(base.currentGrants)) throw Error('Wallet allowances changed.')
  }
  await simulatePool(client, plan)
  const [chain, end] = await Promise.all([client.getChainId(), latestBlock(client)])
  if (chain !== 1 || end !== block) throw Error('Chain or block changed during pricing. Refresh the preview.')
  const final = await readPair(client, end, req)
  if (final.poolSnapshot !== poolSnapshot || String(final.currentGrants) !== String(currentGrants) ||
      final.c.reserve.price !== c.reserve.price || final.d.reserve.price !== d.reserve.price || await latestBlock(client) !== block) {
    throw Error('Position, price or permission changed while quoting.')
  }
  return plan
}
