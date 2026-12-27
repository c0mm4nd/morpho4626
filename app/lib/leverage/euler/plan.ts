import { maxUint256, type Address, type Hex, type PublicClient } from 'viem'
import { WAD } from '../../pool/math'
import { latestBlock } from '../../tx/guarded'
import { borrowOutcome } from '../../tx/outcomes'
import { subAccount } from '../../vault/earnActions'
import { oracleCost, roundingWarning } from '../cost'
import { checkRisk, type RiskPosition } from '../execution'
import { abi, cv, dv, eulerBatch, evc, minimumDebt, oracle, price, roundingReserve, smallExit, usd, usdc, weth, type EulerPlan, type Request } from './route'
import { simulate } from './simulate'
import { admission } from './state'

function position(collateral: bigint, debt: bigint, raw: bigint, liability: bigint, lt: number): RiskPosition {
  if (!debt) return { collateral, debt, health: maxUint256, ltv: 0n }
  if (!raw || !liability) throw new Error('Missing Euler oracle price.')
  return { collateral, debt, health: (raw * BigInt(lt) / 10000n) * WAD / liability, ltv: (liability * WAD + raw - 1n) / raw }
}

export async function buildEuler(client: PublicClient, req: Request, base?: EulerPlan): Promise<EulerPlan> {
  const { user, direction, seed, principal, limits, minutes } = req
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 30) throw new Error('Choose a deadline from 1 to 30 minutes.')
  const account = subAccount(user, req.subId)
  const open = direction === 'open', exit = direction === 'exit'
  const block = await latestBlock(client)
  const deadline = base?.quote.deadline ?? BigInt(Math.floor(Date.now() / 1000) + minutes * 60)
  if (deadline * 1000n <= BigInt(Date.now())) throw new Error('Quote expired.')
  const state = await admission(client, block, user, account, direction)
  const { debt, shares, index, exact, liquidation, approval } = state
  const trade = price(req, state.reserves, debt, base)
  const { inputs, budget, output, debtMax } = trade
  const { sell, repayCap } = inputs
  if (open ? state.walletC < seed || state.cap < output + seed || state.cash < sell : state.colCash < sell) {
    throw new Error('Insufficient wallet balance, vault cash or deposit capacity.')
  }
  const items = eulerBatch(req, trade, deadline)
  const preview = (functionName: 'previewDeposit' | 'previewRedeem' | 'previewWithdraw', n: bigint) =>
    client.readContract({ address: cv, abi, functionName, args: [n], blockNumber: block })
  const value = (n: bigint, asset: Address) => n ? client.readContract({ address: oracle, abi, functionName: 'getQuote',
    args: [n, asset, usd], blockNumber: block }) : 0n
  const release = exit && !debt
  const [beforeC, beforeD, deposited, minted, walletShares, burned] = await Promise.all([
    value(shares, cv), value(debt, usdc),
    preview('previewRedeem', shares), open ? preview('previewDeposit', output) : 0n,
    open ? preview('previewDeposit', seed) : 0n, open ? 0n : preview('previewWithdraw', sell),
  ])
  if (open && (!minted || !walletShares)) throw new Error('Amount too small. Rounding would leave no collateral shares.')
  if (!open && !release && (burned >= shares || !burned)) throw new Error('Insufficient shares.')
  const result = await simulate(client, block, req, account, items, approval)
  if (!result && !open) throw new Error('Full simulation required.')
  const debtAfter = open ? principal : exit ? 0n : debt - repayCap
  const afterShares = result?.col.shares ?? minted + walletShares
  const received = open ? afterShares - (result?.seedShares ?? walletShares) : 0n
  const refund = result?.refund ?? 0n
  const paid = exit ? debt : repayCap
  if (result && (result.loan.borrowed !== debtAfter || (exit && (afterShares || result.loan.isController || result.col.isCollateral)) ||
      (open ? !received || !result.seedShares : result.burned !== burned || (!exit && afterShares !== shares - burned) ||
        result.paid !== paid || output - refund < paid || output - refund > paid + roundingReserve))) {
    throw new Error('Unexpected EVK debt, shares or proceeds.')
  }
  const [raw, liability, collateral, seedAssets, swapAssets] = await Promise.all([
    value(afterShares, cv), value(debtMax, usdc), result?.col.assets ?? preview('previewRedeem', afterShares),
    open ? preview('previewRedeem', result?.seedShares ?? walletShares) : 0n, open ? preview('previewRedeem', received) : 0n,
  ])
  const collateralOut = result?.collateralOut ?? 0n
  const spent = deposited - (exit ? collateralOut : collateral)
  const netInput = !open && spent > sell ? spent : sell
  const netOutput = open ? collateral - seed : paid + refund
  const warnings = new Set<string>()
  const guard = (cost: bigint, proceeds: bigint) => {
    const warning = roundingWarning(cost, proceeds)
    if (warning) warnings.add(warning)
  }
  let impactBps = 0n
  if (!release) {
    const [d, c] = state.reserves
    const [x, y] = open ? [d, c] : [c, d]
    // Include the fractional pool output discarded by integer division. Do not
    // count a price improvement on a fixed quote as a conversion loss.
    const denominator = 1000n * x + 997n * sell
    const fraction = 997n * sell * y % denominator
    const gross = output * denominator + fraction
    const floor = open ? netOutput : output - roundingReserve
    guard(gross * netInput, floor * denominator * sell)
    if (open) {
      guard(seed, seedAssets)
      guard(output, swapAssets)
    }
    const [inputValue, outputValue, floorValue] = await Promise.all([
      value(netInput, open ? usdc : weth), value(netOutput, open ? weth : usdc),
      open ? 0n : value(floor, usdc),
    ])
    impactBps = oracleCost(inputValue, outputValue)
    if (!open) oracleCost(inputValue, floorValue)
    if (open) {
      // Price the reverse trade against reserves *after* this opening.
      const reverse = price({ ...req, direction: 'exit', seed: 0n, principal: 0n }, [d + sell, c - output, 0], principal)
      const required = reverse.inputs.sell
      if (required >= collateral || collateral > state.colCash + seed + output) {
        throw new Error('Insufficient collateral or vault liquidity for full exit.')
      }
      const [cost, proceeds] = await Promise.all([value(required, weth), value(reverse.output - roundingReserve, usdc)])
      oracleCost(cost, proceeds)
    } else if (!exit && debtAfter < minimumDebt) warnings.add(smallExit)
  }
  if (base && [...warnings].some(w => !base.warnings.includes(w))) throw new Error('New warning. Refresh the preview before signing.')
  const before = position(deposited, debt, beforeC, beforeD, liquidation)
  const worst = position(collateral, debtMax, raw, liability, liquidation)
  if (result && debtAfter) {
    const l = result.loan.liquidity
    if (l.unit !== usd || !l.liabilityLiquidation || !l.raw || l.collaterals.length !== 1 || l.collaterals[0] !== cv) {
      throw new Error('Missing liquidation valuation.')
    }
    const hf = l.collateralLiquidation * WAD / l.liabilityLiquidation
    const ltv = (l.liabilityLiquidation * WAD + l.raw - 1n) / l.raw
    if (hf < worst.health) worst.health = hf
    if (ltv > worst.ltv) worst.ltv = ltv
  }
  if (direction === 'partial' && worst.ltv >= before.ltv) throw new Error('This sale would not reduce leverage. Raise the repayment cap or sell less.')
  if (debtMax && raw * BigInt(state.borrowLtv) < liability * 10000n) throw new Error('Above the Euler borrowing limit.')
  const plan: EulerPlan = {
    protocol: 'euler', chainId: 1, user, receiver: user, market: dv, assets: [weth, usdc], account,
    prefix: user.slice(0, 40) as Hex, direction, limits, block, exact, index, shares, before, worst, inputs,
    budget, debtMax, refund, collateralOut, impactBps, netInput, netOutput, liquidation: BigInt(liquidation) * 10n ** 14n, warnings: [...warnings],
    quote: { output, minimum: output, slippageBps: 0n, deadline },
    fees: { borrow: 0n, rate: 0n, flash: 0n, route: (sell * 3n + 999n) / 1000n },
    currentGrants: open ? [approval] : [],
    permissions: open ? [{ kind: 'allowance', token: weth, spender: cv, amount: seed }] : [],
    calls: [{ address: evc, abi, functionName: 'batch', args: [items] }],
    simulated: !!result, funded: !!result && (!open || approval === seed),
    exitProof: exit ? 'verifyDebtMax' : undefined,
    legs: open ? [
      { borrow: borrowOutcome(0n, principal), assetsReceived: principal, debtAfter },
      { sharesReceived: received, redeemable: swapAssets }, { sharesReceived: result?.seedShares ?? walletShares, redeemable: seedAssets },
    ] : release ? [{ redeemable: collateralOut }] : [
      { sharesSpent: burned, redeemable: exit ? collateralOut : collateral },
      { assetsReceived: exit ? output - roundingReserve : refund, repayAll: exit ? debt : undefined },
    ],
  }
  checkRisk(plan)
  // Re-read after pricing, encoding and simulation. An intervening block needs
  // its own complete simulation, never a mix of two blocks' results.
  const [chain, last] = await Promise.all([client.getChainId(), latestBlock(client)])
  if (chain !== 1) throw new Error('Switch to Ethereum.')
  if (last !== block) throw new Error('Block changed during pricing. Refresh the preview.')
  const final = await admission(client, last, user, account, direction)
  if (await latestBlock(client) !== block) throw new Error('Block changed during verification. Refresh the preview.')
  if (final.shares !== shares || final.exact !== exact || final.index !== index || final.approval !== approval ||
      final.reserves[0] !== state.reserves[0] || final.reserves[1] !== state.reserves[1]) throw new Error('Position or price changed.')
  return plan
}
