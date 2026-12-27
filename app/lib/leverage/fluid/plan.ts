import { maxInt128, type PublicClient } from 'viem'
import { firstBorrowError } from '../../lending/fluid'
import { advanceFluid, fluidFee, fullCost } from '../../lending/fluidMath'
import { latestBlock } from '../../tx/guarded'
import { debtLimit, lossBudget } from '../../tx/outcomes'
import { checkRefresh, checkRisk } from '../execution'
import { quoter, usdc } from '../pool/route'
import { project } from './project'
import { simulateFluid } from './receipt'
import { dex, fluidCalls, path, vault, wsteth, type FluidPlan, type FluidRequest } from './route'
import { readTarget } from './state'

export function validateRequest(r: FluidRequest) {
  if (r.nft <= 0n || r.seed || !Number.isInteger(r.minutes) || r.minutes < 1 || r.minutes > 30 ||
      r.slippageBps < 0n || r.slippageBps >= 10000n || [r.principal, r.sell, r.repayCap].some(n => n < 0n || n > maxInt128) ||
      (r.direction === 'open' ? !r.principal || r.sell || r.repayCap :
        r.principal || (r.direction === 'partial' ? !r.repayCap || !r.sell : r.direction !== 'exit' || r.sell || r.repayCap))) {
    throw Error('Select an existing NFT, valid trade amounts, 0–9999 bps slippage and a 1–30 minute deadline.')
  }
}

export async function buildFluid(client: PublicClient, req: FluidRequest, base?: FluidPlan): Promise<FluidPlan> {
  validateRequest(req)
  const { user, direction, nft, principal, minutes, limits, slippageBps } = req
  const open = direction === 'open', exit = direction === 'exit'
  const block = await latestBlock(client)
  const target = await readTarget(client, block, req)
  const { state: s, word, rate, gap, currentGrants } = target
  if (!s.deposited || (!open && !s.debt)) throw Error('Supply collateral first. Only NFTs with debt can deleverage.')
  if (base) {
    if (base.rawPosition !== word || base.nft !== nft) throw Error('NFT position changed. Review a new preview.')
    if (rate !== base.rate || s.fee > base.feeBps) throw Error('Fluid rate or borrow fee changed. Review a new preview.')
    if (String(currentGrants) !== String(base.currentGrants)) throw Error('Wallet allowances changed.')
  }
  const borrowError = open && firstBorrowError(s, principal)
  if (borrowError) throw Error(borrowError)
  const price = async (amount: bigint, reverse = false) => (await client.simulateContract({
    address: quoter, blockNumber: block, abi: dex, functionName: reverse ? 'quoteExactOutput' : 'quoteExactInput',
    args: [path(open || reverse), amount],
  })).result
  let sell = open ? principal : req.sell, repayCap = req.repayCap
  if (exit) {
    if (base) ({ sell, repayCap } = base.inputs)
    else {
      // The first withdrawal re-ticks the debt. Solve for the least exact-input
      // sale covering K calculated on that new tick, then freeze both amounts.
      repayCap = debtLimit(fullCost(s))
      for (let i = 0; i < 4; i++) {
        sell = await price(repayCap, true)
        if (!sell || sell >= s.deposited) throw Error('Insufficient collateral for a full exit.')
        const cap = debtLimit(fullCost(advanceFluid(s, -sell, 0n, s.fee).next))
        if (cap === repayCap) break
        if (i === 3) throw Error('Unstable full repayment quote.')
        repayCap = cap
      }
    }
  }
  const live = await price(sell)
  const min = live - lossBudget(live, slippageBps > 1n ? 1n : slippageBps)
  const quote = base?.quote ?? { output: live, minimum: min < repayCap ? repayCap : min, slippageBps,
    deadline: BigInt(Math.floor(Date.now() / 1000) + minutes * 60) }
  if (!live || live < quote.minimum || quote.slippageBps !== slippageBps || quote.deadline * 1000n <= BigInt(Date.now())) {
    throw Error('Insufficient swap output, changed slippage or expired quote.')
  }
  const inputs = { seed: 0n, sell, principal, repayCap }
  const trade = { direction, nft, user, inputs, quote }
  const outcome = project(s, direction, inputs, { ...quote, output: live }, base && debtLimit(base.before.debt))
  const plan: FluidPlan = {
    ...trade, ...outcome, ...fluidCalls(trade), protocol: 'fluid', atomicRequired: true, chainId: 1, block, rawPosition: word,
    market: vault, receiver: user, assets: [wsteth, usdc], limits, currentGrants, funded: true,
    rate, gap, minimumBorrowing: s.minimum, feeBps: s.fee, budget: repayCap, exitProof: exit ? 'fluidMax' : undefined,
    fees: { rate: BigInt(s.fee), borrow: fluidFee(s, principal, s.fee), flash: 0n, route: (sell * 6n + 9999n) / 10000n },
  }
  checkRisk(plan)
  if (base) {
    checkRefresh(base, plan)
    if (plan.warnings.some(w => !base.warnings.includes(w))) throw Error('New rounding warning. Review the preview.')
  }
  await simulateFluid(client, plan)
  const [chain, end] = await Promise.all([client.getChainId(), latestBlock(client)])
  if (chain !== 1 || end !== block) throw Error('Chain or block changed during pricing. Refresh the preview.')
  const final = await readTarget(client, end, req)
  const fingerprint = (t: typeof target) => JSON.stringify(t, (_, v) => typeof v === 'bigint' ? String(v) : v)
  if (fingerprint(final) !== fingerprint(target) || await latestBlock(client) !== block) {
    throw Error('Fluid position, rate, price or permissions changed while quoting.')
  }
  return plan
}
