import { erc4626Abi, formatUnits, isAddressEqual, parseAbi, parseEventLogs, type Address, type PublicClient, type TransactionReceipt } from 'viem'
import { transfers } from '../../tx/settlement'
import { checkOutcomes } from '../../tx/outcomes'
import { cv, dv, evc, pair, roundingReserve, usdc, verifier, weth, type EulerPlan } from './route'
import { checkSettlement, readState } from './state'

const debtEvents = parseAbi([
  'event Borrow(address indexed account,uint256 assets)',
  'event Repay(address indexed account,uint256 assets)',
])

export async function verifyEuler(client: PublicClient, plan: EulerPlan, receipt: TransactionReceipt) {
  const { user, account, inputs, direction, quote, shares, legs } = plan
  const { logs } = receipt
  const open = direction === 'open', exit = direction === 'exit'
  const post = await readState(client, receipt.blockNumber, user, account)
  checkSettlement(post, direction)
  if (receipt.status !== 'success' || !receipt.to || !isAddressEqual(receipt.to, evc) || !isAddressEqual(receipt.from, user)) {
    throw new Error('Unexpected EVC receipt.')
  }
  const events = parseEventLogs({ abi: debtEvents, logs }).filter(e => isAddressEqual(e.address, dv) && e.args.account === account)
  const deposits = parseEventLogs({ abi: erc4626Abi, eventName: 'Deposit', logs }).filter(e => e.args.receiver === account)
  const withdrawals = parseEventLogs({ abi: erc4626Abi, eventName: 'Withdraw', logs })
    .filter(e => e.args.owner === account && e.args.sender === account)
  const incoming = (vault: Address, sender: Address) => deposits.find(e => isAddressEqual(e.address, vault) && e.args.sender === sender)?.args
  const outgoing = (vault: Address, receiver: Address) => withdrawals.find(e => isAddressEqual(e.address, vault) && e.args.receiver === receiver)?.args
  const deposit = incoming(open ? cv : dv, verifier)
  const returned = outgoing(cv, user)
  function collateralFill(sold: bigint) {
    if (!returned) return ''
    const extra = sold + returned.shares - shares
    if (extra <= 0n) return `Returned ${formatUnits(returned.assets, 18)} WETH`
    // There is one combined redemption. Report the exact extra shares and
    // the combined proceeds without guessing a second redemption price.
    return `Redeemed ${formatUnits(shares - sold, 18)} eWETH-2 · Extra shares swept ${formatUnits(extra, 18)} eWETH-2 · Total proceeds ${formatUnits(returned.assets, 18)} WETH`
  }
  if (exit && !inputs.sell) {
    if (events.length || deposit || !returned || returned.shares < shares || !returned.assets ||
        transfers(receipt, weth, cv, user) !== returned.assets) throw new Error('Unexpected collateral release.')
    return `Controller disabled · ${collateralFill(0n)}`
  }
  // With zero live debt repayWithShares returns (0, 0) without either burn or Repay.
  const skipRepay = !open && !post.debt && !events.length
  const paid = events[0]?.args.assets ?? 0n
  if ((!skipRepay && (events.length !== 1 || events[0].eventName !== (open ? 'Borrow' : 'Repay') || !paid)) ||
      !deposit || deposit.assets < quote.output || post.debt > plan.debtMax ||
      transfers(receipt, open ? usdc : weth, open ? dv : cv, pair) !== inputs.sell ||
      transfers(receipt, open ? weth : usdc, pair, open ? verifier : dv) !== quote.output) {
    throw new Error('Unexpected transfers, debt or deposit. Inspect the receipt.')
  }
  const extra = deposit.assets - quote.output
  const historical = extra ? ` · Extra balance swept +${formatUnits(extra, open ? 18 : 6)} ${open ? 'WETH' : 'USDC'}` : ''
  if (open) {
    const seed = incoming(cv, user)
    if (!seed || seed.assets !== inputs.seed || paid !== inputs.principal || post.debt !== inputs.principal ||
        post.approval || post.shares !== seed.shares + deposit.shares || transfers(receipt, weth, user, cv) !== inputs.seed ||
        transfers(receipt, weth, verifier, cv) !== deposit.assets) throw new Error('Unexpected funding or remaining approval.')
    checkOutcomes({ sharesReceived: legs[1].sharesReceived }, { sharesReceived: deposit.shares })
    checkOutcomes({ sharesReceived: legs[2].sharesReceived }, { sharesReceived: seed.shares })
    return `Borrowed ${formatUnits(paid, 6)} USDC · Deposited ${formatUnits(inputs.seed + quote.output, 18)} WETH${historical}`
  }
  const sold = outgoing(cv, pair)
  const burned = outgoing(dv, account), refund = outgoing(dv, user)
  if (!sold || sold.assets !== inputs.sell || (skipRepay ? !!burned : burned?.assets !== paid) || paid > inputs.repayCap ||
      (post.debt && paid !== inputs.repayCap) ||
      !refund || refund.shares + (burned?.shares ?? 0n) !== deposit.shares || transfers(receipt, usdc, dv, user) !== refund.assets ||
      (exit ? !returned || sold.shares + returned.shares < shares || transfers(receipt, weth, cv, user) !== returned.assets
        : post.shares + sold.shares !== shares || returned)) throw new Error('Unexpected repayment or redemption.')
  const cost = deposit.assets - refund.assets
  if (cost < paid || cost > paid + roundingReserve || (exit && cost > plan.budget)) throw new Error('Unexpected conversion cost.')
  checkOutcomes({ sharesSpent: legs[0].sharesSpent }, { sharesSpent: sold.shares })
  const out = returned ? ` · ${collateralFill(sold.shares)}` : ''
  const cleared = !exit && !post.debt ? ' · Debt cleared. Use Full exit to disable the controller and recover WETH.' : ''
  const capped = !exit && paid < inputs.repayCap ? ' (capped at live debt)' : ''
  return `Repaid ${formatUnits(paid, 6)} USDC${capped} · Requested cap ${formatUnits(inputs.repayCap, 6)} USDC · Cost ${formatUnits(cost, 6)} · Wallet refund ${formatUnits(refund.assets, 6)} USDC${out}${historical}${cleared}`
}
