import { encodeFunctionData, erc20Abi, formatUnits, isAddressEqual, parseAbi, parseEventLogs,
  type Address, type Log, type PublicClient, type TransactionReceipt } from 'viem'
import { balance, scaled } from '../../pool/math'
import { transfers } from '../../tx/settlement'
import { checkApproval, methodNotFound } from '../../tx/preflight'
import type { ContractCall } from '../../tx/useTxFlow'
import { adapter, augustus, bundler, ga, markets, migration, morpho, pair, usdc, weth, type PoolPlan } from './route'
import { probes, readPair } from './state'

const events = parseAbi([
  'event Supply(address indexed reserve,address user,address indexed onBehalfOf,uint256 amount,uint16 indexed referralCode)',
  'event Borrow(address indexed reserve,address user,address indexed onBehalfOf,uint256 amount,uint8 mode,uint256 rate,uint16 indexed referralCode)',
  'event Repay(address indexed reserve,address indexed user,address indexed repayer,uint256 amount,bool useATokens)',
  'event Withdraw(address indexed reserve,address indexed user,address indexed to,uint256 amount)',
  'event FlashLoan(address indexed caller,address indexed token,uint256 assets)',
])
function checkEvents(p: PoolPlan, logs: Log[], income: bigint) {
  const { user, direction, market, inputs: { seed, principal, sell, repayCap }, quote } = p
  const { aToken, cash } = markets[p.protocol]
  const flash = !p.atomicRequired, open = direction === 'open', exit = direction === 'exit'
  const parsed = parseEventLogs({ abi: events, logs })
  const pool = parsed.filter(e => isAddressEqual(e.address, market))
  const transfers = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs })
  const sent = (asset: Address, from: Address, to: Address) => transfers
    .filter(e => isAddressEqual(e.address, asset) && isAddressEqual(e.args.from, from) && isAddressEqual(e.args.to, to))
    .reduce((sum, e) => sum + e.args.value, 0n)
  const output = sent(open ? weth : usdc, pair, flash ? augustus : user)
  if (output < quote.minimum || sent(open ? usdc : weth, flash ? adapter : user, pair) !== sell) throw Error('Swap transfer mismatch.')
  if (open) {
    const loan = pool.find(e => e.eventName === 'Borrow')?.args
    const supplied = pool.filter(e => e.eventName === 'Supply')
    const expected = seed ? [seed, quote.minimum] : [quote.minimum]
    if (!loan || loan.reserve !== usdc || loan.user !== user || loan.onBehalfOf !== user || loan.amount !== principal ||
        loan.mode !== 2 || supplied.length !== expected.length || supplied.some(({ args: a }, i) =>
          a.user !== user || a.onBehalfOf !== user || a.reserve !== weth || a.amount !== expected[i]) ||
        sent(usdc, cash, user) !== principal || sent(weth, user, aToken) !== seed + quote.minimum) throw Error('Funding or self-borrow mismatch.')
    return { output, paid: 0n, returned: 0n, refund: output - quote.minimum, extra: 0n, extraWeth: 0n }
  }
  const repay = pool.find(e => e.eventName === 'Repay')?.args
  const payer = flash ? migration : user
  const withdrawals = pool.filter(e => e.eventName === 'Withdraw')
  const withdrawn = withdrawals[0]?.args.amount
  const returned = withdrawals[1]?.args.amount ?? 0n
  if (!repay || repay.user !== user || repay.repayer !== payer || repay.useATokens || !repay.amount ||
      repay.amount > repayCap || repay.reserve !== usdc || sent(usdc, payer, cash) !== repay.amount ||
      withdrawals.length !== (exit ? 2 : 1) || withdrawals.some(({ args: a }) =>
        a.reserve !== weth || a.user !== payer || a.to !== (flash ? adapter : user)) ||
      (flash ? withdrawn < sell : withdrawn !== sell) || (exit && !returned) ||
      sent(weth, aToken, flash ? adapter : user) !== withdrawn + returned) throw Error('Pool repayment or withdrawal mismatch.')
  let extra = 0n
  if (flash) {
    const loan = parsed.find(e => e.eventName === 'FlashLoan' && isAddressEqual(e.address, morpho))
    if (loan?.eventName !== 'FlashLoan' || loan.args.assets !== repayCap || loan.args.caller !== ga || loan.args.token !== usdc ||
        sent(usdc, morpho, ga) !== repayCap || sent(usdc, ga, migration) !== repayCap || sent(usdc, ga, morpho) !== repayCap ||
        sent(aToken, user, migration) !== sell || sent(usdc, augustus, adapter) !== output || sent(usdc, adapter, ga) !== output ||
        sent(weth, adapter, user) < withdrawn - sell || sent(usdc, ga, user) < output - repayCap ||
        sent(usdc, migration, user) < repayCap - repay.amount) throw Error('Flash principal, sweep or adapter transfer mismatch.')
    extra = sent(usdc, ga, user) + sent(usdc, migration, user) + sent(usdc, adapter, user) - (output - repay.amount)
  }
  const received = flash ? sent(weth, adapter, user) + sent(weth, migration, user) : returned
  const collateral = splitCollateral(p, income, received)
  return { output, paid: repay.amount, ...collateral, refund: output - repay.amount, extra }
}

// Attribute only the confirmed shares at the settlement index to the trade.
// A flash withdrawal can also release a wei of ordinary aToken rounding.
export function splitCollateral(p: PoolPlan, income: bigint, received: bigint) {
  const modern = p.protocol === 'aave'
  const sold = scaled(p.inputs.sell, income, modern, true)
  const expected = !p.atomicRequired ? balance(sold, income, modern, false) - p.inputs.sell
    : p.direction === 'exit' && p.scaledSupply > sold ? balance(p.scaledSupply - sold, income, modern, false) : 0n
  const returned = received < expected ? received : expected
  return { returned, extraWeth: received - returned }
}

// The transaction's own indexes distinguish principal from interest. A full
// exit deliberately permits a changed balance only if both sides are zero.
function checkShares(p: PoolPlan, paid: bigint, supply: bigint, debt: bigint, income: bigint, index: bigint) {
  const { direction, inputs } = p
  if (direction === 'exit') {
    if (supply || debt) throw Error('Full exit left a scaled balance.')
    return
  }
  const modern = p.protocol === 'aave'
  const deposit = (amount: bigint) => scaled(amount, income, modern, false)
  if (direction === 'open') {
    if (supply !== p.scaledSupply + deposit(inputs.seed) + deposit(p.quote.minimum) ||
        debt !== p.scaledDebt + scaled(inputs.principal, index, modern, true)) throw Error('Unexpected scaled principal or collateral.')
    return
  }
  const owed = balance(p.scaledDebt, index, modern, true)
  if (paid !== (owed < inputs.repayCap ? owed : inputs.repayCap) ||
      supply !== p.scaledSupply - scaled(inputs.sell, income, modern, true) ||
      debt !== (paid === owed ? 0n : p.scaledDebt - scaled(paid, index, modern, false))) {
    throw Error('Unexpected remaining collateral or debt.')
  }
}

export async function simulatePool(client: PublicClient, plan: PoolPlan) {
  const { user, block, calls, currentGrants, atomicRequired: atomic } = plan
  const { shares, grants, cleanup } = probes({ ...plan, atomic })
  const prep: ContractCall[] = []
  if (!atomic && currentGrants[0] !== plan.inputs.sell) {
    const approve = (amount: bigint) => prep.push({ address: markets.aave.aToken, abi: erc20Abi, functionName: 'approve', args: [ga, amount] })
    if (currentGrants[0]) approve(0n)
    approve(plan.inputs.sell)
  }
  const batch = [...prep, ...calls, ...shares, ...grants, ...cleanup]
  const { results } = await client.simulateCalls({ blockNumber: block, account: user,
    calls: batch.map(c => ({ to: c.address, data: encodeFunctionData(c) })) }).catch(error => {
    if (methodNotFound(error)) throw Error('Pool leverage requires an RPC with eth_simulateV1 to verify transfers and permissions.')
    throw error
  })
  if (results.length !== batch.length) throw Error('Incomplete wallet simulation.')
  results.forEach((row, i) => {
    if (row.status !== 'success') throw Error(`Simulation failed at ${batch[i].functionName}. Check Pool limits, liquidity and approvals.`, { cause: row.error })
    if (batch[i].functionName === 'approve') checkApproval(row.data)
  })
  const [supply, debt, income, index, ...residuals] = results.slice(prep.length + calls.length).map(r => BigInt(r.data!))
  if (residuals.some(Boolean) || !income || !index) {
    throw Error('Simulated position, allowance, delegation or transit balance mismatch.')
  }
  const deal = checkEvents(plan, results.flatMap(r => r.logs ?? []), income)
  checkShares(plan, deal.paid, supply, debt, income, index)
  if (deal.extra || deal.extraWeth || deal.output < plan.quote.minimum) throw Error('Unexpected simulated proceeds.')
}

export async function verifyPool(client: PublicClient, p: PoolPlan, receipt: TransactionReceipt) {
  const { direction, inputs, user, atomicRequired: atomic } = p
  if (receipt.status !== 'success' || (!atomic && (!receipt.to || !isAddressEqual(receipt.from, user) || !isAddressEqual(receipt.to, bundler)))) throw Error('Unexpected Pool receipt.')
  let remaining: bigint | undefined
  let deal: ReturnType<typeof checkEvents> | undefined
  try {
    const { c, d, currentGrants } = await readPair(client, receipt.blockNumber, { ...p, atomic, repayCap: 0n })
    remaining = d.reserve.debt
    deal = checkEvents(p, receipt.logs, c.supplyIndex)
    if (currentGrants.some(Boolean)) throw Error('Permission remains after settlement.')
    checkShares(p, deal.paid, c.scaledSupply, d.scaledDebt, c.supplyIndex, d.debtIndex)
  } catch (cause) {
    if (atomic) throw cause
    // A changed account configuration may prevent a complete pair read.
    // Only report the amounts independently supported by this receipt/block.
    const reason = cause instanceof Error ? cause.message : 'Position mismatch.'
    const fill = deal ? fillDetails(inputs.repayCap, deal) : repaymentEvidence(p, receipt)
    remaining ??= await client.readContract({ address: markets.aave.variable, abi: erc20Abi, functionName: 'balanceOf',
      args: [user], blockNumber: receipt.blockNumber }).catch(() => undefined)
    const debt = remaining == null ? 'unverified' : `${usd(remaining)} USDC`
    throw Error(`${reason} ${fill} · Remaining debt ${debt}. Check your position. Do not repeat this transaction.`, { cause })
  }
  if (direction === 'open') {
    return `Borrowed ${usd(inputs.principal)} USDC · Supplied ${eth(inputs.seed + p.quote.minimum)} WETH · Returned ${eth(deal.refund)} WETH`
  }
  return fillDetails(inputs.repayCap, deal) + (remaining === 0n ? ' · Debt cleared' : '')
}

const eth = (n: bigint) => formatUnits(n, 18), usd = (n: bigint) => formatUnits(n, 6)

export function fillDetails(cap: bigint, { paid, refund, returned, extra, extraWeth }: Omit<ReturnType<typeof checkEvents>, 'output'>) {
  return `Requested cap ${usd(cap)} USDC · Repaid ${usd(paid)} USDC · Returned ${usd(refund)} USDC and ${eth(returned)} WETH` +
    (extra ? ` · Extra sweep ${usd(extra)} USDC` : '') + (extraWeth ? ` · Extra sweep ${eth(extraWeth)} WETH` : '')
}

function repaymentEvidence(p: PoolPlan, receipt: TransactionReceipt) {
  const payments = parseEventLogs({ abi: events, logs: receipt.logs, eventName: 'Repay' })
    .filter(e => isAddressEqual(e.address, p.market) && e.args.reserve === usdc && e.args.user === p.user &&
      e.args.repayer === migration && !e.args.useATokens)
  const amount = payments[0]?.args.amount
  const verified = payments.length === 1 && amount && amount === transfers(receipt, usdc, migration, markets.aave.cash)
  return `Requested cap ${usd(p.inputs.repayCap)} USDC · ` + (verified ? `Repaid ${usd(amount)} USDC` : 'Repayment unverified')
}
