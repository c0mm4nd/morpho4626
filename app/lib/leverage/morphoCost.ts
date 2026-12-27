import { erc4626Abi, type Address, type PublicClient } from 'viem'
import type { AccrualPosition } from '@morpho-org/blue-sdk'
import type { SwapPlan, SwapSellQuote } from '../../../sdk/morphoSwapLeverage'
import type { DraftState, VaultSnapshot } from './types'
import { oracleCost, roundingWarning } from './cost'

const scale = 10n ** 36n

// Price only the collateral delta. Use the change in payable debt, including
// share rounding. Flash principal cancels against repayment.
function cost(before: AccrualPosition, after: AccrualPosition, open: boolean, wallet: bigint, principal: bigint,
  pairs: [bigint, bigint][], extraShares = 0n) {
  const price = before.market.price
  if (!price) throw new Error('Missing Morpho oracle price.')
  const debt = open ? after.borrowAssets - before.borrowAssets : before.borrowAssets - after.borrowAssets
  const shares = open ? after.collateral - before.collateral + extraShares : before.collateral - after.collateral
  pairs.push(open ? [debt, principal] : [principal, debt])
  const warnings = new Set<string>()
  for (const [gross, net] of pairs) {
    const warning = roundingWarning(gross, net)
    if (warning) warnings.add(warning)
  }
  const loan = (debt + wallet) * scale
  const collateral = shares * price
  return { bps: open ? oracleCost(loan, collateral) : oracleCost(collateral, loan), warnings: [...warnings] }
}

type VaultPlan = NonNullable<DraftState['plan']>
type Conversion = { shares: bigint; assets: bigint; value: bigint }

// Loop legs can be smaller than the aggregate sizing quote. Read the actual
// ERC-4626 previews for those amounts, never infer them from the slippage cap.
export function splitAmounts(plan: VaultPlan, vault: VaultSnapshot) {
  return 'summary' in plan
    ? plan.summary.iterations.map(l => l.depositAssets).filter(a => a && a !== vault.depositAssets)
    : plan.loop.iterations.map(l => l.withdrawCollateralAssets).filter(s => s && s !== vault.redeemShares)
}

export async function readConversions(client: PublicClient, address: Address, amounts: bigint[], deposit: boolean) {
  return Promise.all(amounts.map(async amount => {
    const read = (functionName: 'previewDeposit' | 'previewRedeem' | 'previewMint', n: bigint) =>
      client.readContract({ address, abi: erc4626Abi, functionName, args: [n] })
    const shares = deposit ? await read('previewDeposit', amount) : amount
    const [assets, value] = await Promise.all([deposit ? amount : read('previewMint', shares), read('previewRedeem', shares)])
    return { shares, assets, value }
  }))
}

export function vaultCost(before: AccrualPosition, plan: VaultPlan, vault: VaultSnapshot, split: Conversion[] = []) {
  const pairs: [bigint, bigint][] = []
  let roundingBps = 0n
  function conversion(assets: bigint, value: bigint) {
    if (!assets || !value) throw new Error('Missing vault conversion.')
    pairs.push([assets, value])
    const loss = ((assets - value) * 10000n + assets - 1n) / assets
    if (loss > roundingBps) roundingBps = loss
  }
  if (vault.wrappedFlashLoanShares) conversion(vault.wrappedFlashLoanRepaymentAssets, vault.wrappedFlashLoanRedeemAssets)
  let correction = 0n
  if ('summary' in plan) {
    const s = plan.summary
    const route = vault.depositAssetRoute
    for (const leg of s.iterations) {
      if (!leg.depositAssets) continue
      if (route?.kind === 'psm') {
        const expected = leg.loanTokenSpentForDeposit * route.to18ConversionFactor * (10n ** 18n - route.sellGemFeeWad)
        pairs.push([expected, leg.depositAssets * 10n ** 18n])
      }
      const actual = leg.depositAssets === vault.depositAssets
        ? { shares: vault.previewDepositShares, value: vault.depositValue } : split.find(c => c.assets === leg.depositAssets)
      if (!actual) throw new Error('Missing vault leg preview.')
      conversion(leg.depositAssets, actual.value)
      correction += actual.shares - leg.depositShares
    }
    return { ...cost(before, s.finalPosition, true, s.walletAssetsIn - s.netLoanTokenOut, s.additionalBorrowAssets, pairs, correction), roundingBps }
  }
  const l = plan.loop
  for (const leg of l.iterations) {
    if (!leg.withdrawCollateralAssets) continue
    const actual = leg.withdrawCollateralAssets === vault.redeemShares
      ? { assets: vault.redeemCost, value: vault.previewRedeemAssets } : split.find(c => c.shares === leg.withdrawCollateralAssets)
    if (!actual) throw new Error('Missing vault leg preview.')
    conversion(actual.assets, actual.value)
    correction += actual.value - leg.redeemAssets
  }
  return { ...cost(before, l.finalPosition, false, l.netLoanTokenOut + correction, l.totalRepayAssets, pairs), roundingBps }
}

export function swapCost(before: AccrualPosition, plan: SwapPlan, quote: SwapSellQuote, open: boolean, slippage: number) {
  const min = quote.minDstAmount
  const pairs: [bigint, bigint][] = [[quote.quotedDstAmount * BigInt(10000 - slippage), min * 10000n]]
  if (open) return cost(before, plan.finalPosition, true, quote.srcAmount - plan.flashAssets, plan.flashAssets, pairs)
  const principal = min < before.borrowAssets ? min : before.borrowAssets
  return cost(before, plan.finalPosition, false, min - principal, principal, pairs)
}
