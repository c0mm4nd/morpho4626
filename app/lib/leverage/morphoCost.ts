import type { AccrualPosition } from '@morpho-org/blue-sdk'
import type { SwapPlan, SwapSellQuote } from '../../../sdk/morphoSwapLeverage'
import type { DraftState, VaultSnapshot } from './types'
import { oracleCost, roundingWarning } from './cost'

const scale = 10n ** 36n

// Price only the collateral delta. Use the change in payable debt, including
// share rounding. Flash principal cancels against repayment.
function cost(before: AccrualPosition, after: AccrualPosition, open: boolean, wallet: bigint, principal: bigint,
  pairs: [bigint, bigint][]) {
  const price = before.market.price
  if (!price) throw new Error('Missing Morpho oracle price.')
  const debt = open ? after.borrowAssets - before.borrowAssets : before.borrowAssets - after.borrowAssets
  const shares = open ? after.collateral - before.collateral : before.collateral - after.collateral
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

export function vaultCost(before: AccrualPosition, plan: NonNullable<DraftState['plan']>, vault: VaultSnapshot) {
  const pairs: [bigint, bigint][] = []
  if (vault.wrappedFlashLoanShares) pairs.push([vault.wrappedFlashLoanRepaymentAssets, vault.wrappedFlashLoanRedeemAssets])
  if ('summary' in plan) {
    const s = plan.summary
    pairs.push([vault.depositAssets, vault.depositValue])
    const route = vault.depositAssetRoute
    for (const leg of s.iterations) {
      if (route?.kind === 'psm') {
        const expected = leg.loanTokenSpentForDeposit * route.to18ConversionFactor * (10n ** 18n - route.sellGemFeeWad)
        pairs.push([expected, leg.depositAssets * 10n ** 18n])
      }
      pairs.push([leg.depositAssets * vault.previewDepositShares, leg.depositShares * vault.depositValue])
    }
    return cost(before, s.finalPosition, true, s.walletAssetsIn - s.netLoanTokenOut, s.additionalBorrowAssets, pairs)
  }
  const l = plan.loop
  pairs.push([vault.redeemCost, vault.previewRedeemAssets])
  for (const leg of l.iterations) pairs.push([leg.withdrawCollateralAssets * vault.redeemCost, leg.redeemAssets * vault.redeemShares])
  return cost(before, l.finalPosition, false, l.netLoanTokenOut, l.totalRepayAssets, pairs)
}

export function swapCost(before: AccrualPosition, plan: SwapPlan, quote: SwapSellQuote, open: boolean, slippage: number) {
  const min = quote.minDstAmount
  const pairs: [bigint, bigint][] = [[quote.quotedDstAmount * BigInt(10000 - slippage), min * 10000n]]
  if (open) return cost(before, plan.finalPosition, true, quote.srcAmount - plan.flashAssets, plan.flashAssets, pairs)
  const principal = min < before.borrowAssets ? min : before.borrowAssets
  return cost(before, plan.finalPosition, false, min - principal, principal, pairs)
}
