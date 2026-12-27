import { decodeFunctionResult, encodeFunctionData, erc20Abi, formatUnits, isAddressEqual, parseEventLogs,
  type Address, type Log, type PublicClient, type TransactionReceipt } from 'viem'
import { operate } from '../../lending/fluid'
import { advanceFluid, fullCost, unpackPosition, type RawPosition } from '../../lending/fluidMath'
import { fluidResolverAbi } from '../../protocols/positions/fluid'
import { checkApproval } from '../../tx/preflight'
import { pair, router, usdc, weth } from '../pool/route'
import { liquidity, vault, wsteth, wstPair, type FluidPlan } from './route'
import { probes, readTarget } from './state'

function checkEvents(p: FluidPlan, logs: Log[]) {
  const { user, nft, inputs: { sell, repayCap }, direction, quote } = p
  const open = direction === 'open', exit = direction === 'exit'
  const events = parseEventLogs({ abi: operate, logs, eventName: 'LogOperate' }).filter(e => isAddressEqual(e.address, vault))
  if (events.length !== 2 || events.some(({ args: a }) => a.nftId !== nft || a.user !== user || a.to !== user)) {
    throw Error('Unexpected Fluid NFT, caller or recipient.')
  }
  const [first, last] = events.map(e => e.args)
  const paid = open ? 0n : -last.debt, returned = exit ? -last.col : 0n
  if (first.col !== (open ? 0n : -sell) || first.debt !== (open ? sell : 0n) ||
      (open ? last.col !== quote.minimum || last.debt !== 0n : exit ? paid <= 0n || returned <= 0n || paid > repayCap
        : paid !== repayCap || last.col !== 0n)) throw Error('Unexpected Fluid deposit, withdrawal or debt change.')
  const approvals = parseEventLogs({ abi: erc20Abi, logs, eventName: 'Approval' })
  for (const { token, spender, amount } of p.permissions) {
    const values = approvals.filter(e => isAddressEqual(e.address, token) && e.args.owner === user && e.args.spender === spender)
      .map(e => e.args.value)
    // wstETH also emits Approval(0) when transferFrom exhausts its grant.
    if (values.length < 3 || values[0] !== 0n || values[1] !== amount || values.slice(2).some(Boolean)) {
      throw Error('Missing or unexpected wallet allowance reset, grant or cleanup.')
    }
  }
  const transfers = parseEventLogs({ abi: erc20Abi, logs, eventName: 'Transfer' })
  const sent = (token: Address, from: Address, to: Address) => transfers.filter(e => isAddressEqual(e.address, token) &&
    e.args.from === from && e.args.to === to).reduce((sum, e) => sum + e.args.value, 0n)
  const source = open ? pair : wstPair, destination = open ? wstPair : pair
  const input = open ? usdc : wsteth, output = open ? wsteth : usdc
  const bridge = sent(weth, source, router), bought = sent(output, destination, user)
  if (!bridge || sent(weth, router, destination) !== bridge || sent(input, user, source) !== sell || bought < quote.minimum ||
      sent(input, liquidity, user) !== sell + returned || sent(output, user, liquidity) !== (open ? quote.minimum : paid)) {
    throw Error('Unexpected Fluid or Uniswap transfers.')
  }
  return { paid, returned, change: bought - (open ? quote.minimum : paid) }
}

// Reconstruct the signed position at the settlement indices. A live full exit
// intentionally covers later changes, provided the NFT really is empty.
function firstOperation(p: FluidPlan, raw: RawPosition, rounding: 'floor' | 'ceil' = 'floor') {
  const { collateral, gross, dust } = unpackPosition(p.rawPosition)
  const initial = { ...raw, collateralRaw: collateral, debtRaw: gross - dust }
  return advanceFluid(initial, p.direction === 'open' ? 0n : -p.inputs.sell, p.inputs.principal, p.feeBps, rounding)
}

function checkPosition(p: FluidPlan, raw: RawPosition, supply: bigint, debt: bigint) {
  if (p.direction === 'exit') {
    if (supply || debt || raw.collateralRaw || raw.debtRaw) throw Error('Full exit left collateral or debt.')
    return
  }
  // Compare complete projections. A conservative preview can be a unit
  // higher than the deployed fee mode, but no generic tolerance is allowed.
  const matches = (rounding: 'floor' | 'ceil') => {
    const first = firstOperation(p, raw, rounding)
    const final = advanceFluid(first.next, p.direction === 'open' ? p.quote.minimum : 0n, -p.inputs.repayCap, p.feeBps)
    return supply === final.collateralAfter && debt === final.debtAfter &&
      raw.collateralRaw === final.next.collateralRaw && raw.debtRaw === final.next.debtRaw
  }
  if (!matches('floor') && (!p.feeBps || !matches('ceil'))) {
    throw Error('NFT collateral or debt differs from the signed position. Do not repeat this transaction.')
  }
}

export async function simulateFluid(client: PublicClient, p: FluidPlan) {
  const { grants, transit, owner, raw, position } = probes(p)
  const prices = { address: position.address, abi: fluidResolverAbi, functionName: 'getVaultEntireData', args: [vault] } as const
  const batch = [...p.calls, owner, raw, position, prices, ...grants, ...transit]
  const { results } = await client.simulateCalls({ account: p.user, blockNumber: p.block,
    calls: batch.map(c => ({ to: c.address, data: encodeFunctionData(c) })) })
  if (results.length !== batch.length) throw Error('Incomplete Fluid simulation.')
  results.forEach((r, i) => {
    if (r.status !== 'success') throw Error('Simulation failed at ' + batch[i].functionName + '. Check Fluid limits and liquidity.', { cause: r.error })
    if (batch[i].functionName === 'approve') checkApproval(r.data)
  })
  const [holder, word, data, vaultData, ...cleanup] = results.slice(p.calls.length).map(r => r.data!)
  const [n, v] = decodeFunctionResult({ ...position, data })
  if (decodeFunctionResult({ ...owner, data: holder }) !== p.user || n.owner !== p.user || n.nftId !== p.nft || v.vault !== vault ||
      n.isLiquidated || cleanup.some(d => BigInt(d))) throw Error('Unexpected NFT owner, allowance or transit balance.')
  const { collateral, gross, dust } = unpackPosition(BigInt(word))
  checkEvents(p, results.flatMap(r => r.logs ?? []))
  // eth_simulateV1 uses the next block timestamp. Read its exchange prices
  // from the full resolver return, beyond the short positionByNftId ABI.
  const full = decodeFunctionResult({ ...prices, data: vaultData })
  checkPosition(p, { collateralRaw: collateral, debtRaw: gross - dust,
    supplyIndex: full.pricesAndRates[6], borrowIndex: full.pricesAndRates[7] }, n.supply, n.borrow)
}

const usd = (n: bigint) => formatUnits(n, 6) + ' USDC'
const eth = (n: bigint) => formatUnits(n, 18) + ' wstETH'

export async function verifyFluid(client: PublicClient, p: FluidPlan, receipt: TransactionReceipt) {
  if (receipt.status !== 'success') throw Error('Fluid transaction reverted.')
  const { paid, returned, change } = checkEvents(p, receipt.logs)
  const { state, currentGrants } = await readTarget(client, receipt.blockNumber, p)
  const detail = 'NFT #' + p.nft + ' · ' + (p.direction === 'open'
    ? 'Borrowed ' + usd(p.inputs.principal) + ' · Supplied ' + eth(p.quote.minimum) + ' · Returned ' + eth(change)
    : 'Budget ' + usd(p.inputs.repayCap) + ' · Repaid ' + usd(paid) + ' · Returned ' + usd(change) + ' and ' + eth(returned))
    + ' · Remaining debt ' + usd(state.debt)
  try {
    if (currentGrants.some(Boolean)) throw Error('Allowance remains after settlement.')
    checkPosition(p, state, state.deposited, state.debt)
  } catch (error) {
    throw Error(detail + '. ' + (error as Error).message, { cause: error })
  }
  if (p.direction !== 'exit') return detail
  const projected = firstOperation(p, state)
  const extra = returned - (projected.collateralAfter - 1n)
  const difference = paid - fullCost(projected.next)
  return detail + ' · Empty NFT retained in your wallet.' +
    (extra > 0n ? ' Includes ' + eth(extra) + ' extra collateral.' : '') +
    (difference > 0n ? ' Payment includes ' + usd(difference) + ' above the confirmed position at settlement rates.' : '')
}
