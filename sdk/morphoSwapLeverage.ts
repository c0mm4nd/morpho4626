import { AccrualPosition, MathLib } from '@morpho-org/blue-sdk'
import type { Action } from '@morpho-org/bundler-sdk-viem'
import { maxUint256, zeroAddress, type Address, type Hex } from 'viem'

import {
  buildMorphoAuthorizationPair,
  cloneAccrualPosition,
  requireBundler3,
  buildRepayAction,
  computeMinSharePriceE27,
  type MarketParams,
  type MorphoAuthorizationPair,
} from './morphoBundlerOfficial.js'

/** A Velora (ParaSwap) Augustus v6.2 sell quote, encoded for the ParaswapAdapter as receiver-agnostic calldata. */
export type SwapSellQuote = {
  augustus: Address
  callData: Hex
  srcToken: Address
  dstToken: Address
  srcAmount: bigint
  /** Quoted output before slippage. */
  quotedDstAmount: bigint
  /** Minimum output after slippage; the adapter scales it if it sells its entire balance. */
  minDstAmount: bigint
  offsets: { exactAmount: bigint; limitAmount: bigint; quotedAmount: bigint }
}

export type SwapPlan = {
  authorization: MorphoAuthorizationPair
  actions: Action[]
  finalPosition: AccrualPosition
  flashAssets: bigint
  summary: Record<string, bigint>
}

type CommonParameters = {
  chainId: number
  account: Address
  marketParams: MarketParams
  /** Accrued position with an oracle price on its market, used for the health check. */
  position: AccrualPosition
  authorizationNonce: bigint
  authorizationDeadline: bigint
  autoRevoke?: boolean
  /** Skip `setAuthorizationWithSig(true)` when GeneralAdapter1 is already authorized. */
  skipInitialAuthorization?: boolean
}

function addresses(chainId: number) {
  const bundler3 = requireBundler3(chainId)
  if (!bundler3.paraswapAdapter || bundler3.paraswapAdapter === zeroAddress) throw new Error('ParaswapAdapter is not deployed on this chain.')
  return { generalAdapter1: bundler3.generalAdapter1, paraswapAdapter: bundler3.paraswapAdapter, bundler3: bundler3.bundler3 }
}

function wrapWithAuthorization(parameters: CommonParameters, body: Action[], sweep: Address[]) {
  const { generalAdapter1 } = addresses(parameters.chainId)
  const authorization = buildMorphoAuthorizationPair({
    chainId: parameters.chainId,
    account: parameters.account,
    nonce: parameters.authorizationNonce,
    deadline: parameters.authorizationDeadline,
    autoRevoke: parameters.autoRevoke,
    skipInitialAuthorization: parameters.skipInitialAuthorization,
  })
  const actions: Action[] = []
  if (authorization.authorize) actions.push({ type: 'morphoSetAuthorizationWithSig', args: [authorization.authorize, null, false] })
  actions.push(...body)
  // Return any leftover tokens (swap surplus, rounding dust) to the account.
  for (const token of sweep) {
    actions.push({ type: 'erc20Transfer', args: [token, parameters.account, maxUint256, generalAdapter1, false] })
  }
  if (authorization.revoke) actions.push({ type: 'morphoSetAuthorizationWithSig', args: [authorization.revoke, null, false] })
  return { authorization, actions }
}

/** Runs a blue-sdk position transition, mapping its insufficient-collateral error to a user-facing message. */
function simulate<T>(transition: () => T, message: string): T {
  let result: T
  try {
    result = transition()
  } catch (error) {
    if (error instanceof Error && /insufficient collateral/i.test(error.message)) throw new Error(message)
    throw error
  }
  if ((result as { isHealthy?: boolean }).isHealthy === false) throw new Error(message)
  return result
}

function assertSwap(quote: SwapSellQuote, srcToken: Address, dstToken: Address) {
  if (quote.srcToken.toLowerCase() !== srcToken.toLowerCase() || quote.dstToken.toLowerCase() !== dstToken.toLowerCase()) {
    throw new Error('Swap quote tokens do not match the market.')
  }
  if (quote.minDstAmount <= 0n) throw new Error('Swap quote returns nothing after slippage.')
}

/**
 * Leverage through a swap: flash-borrow loan token, sell wallet + flash for collateral via ParaswapAdapter,
 * supply it as collateral, then borrow exactly the flash amount so GeneralAdapter1 can repay Morpho.
 */
export function buildSwapLeveragePlan(parameters: CommonParameters & {
  walletAssets: bigint
  flashAssets: bigint
  swap: SwapSellQuote
  borrowSlippageBps: bigint
}): SwapPlan {
  const { marketParams, position, walletAssets, flashAssets, swap } = parameters
  const { generalAdapter1, paraswapAdapter } = addresses(parameters.chainId)
  assertSwap(swap, marketParams.loanToken, marketParams.collateralToken)
  if (flashAssets <= 0n) throw new Error('Flash loan size must be greater than zero.')
  if (walletAssets < 0n || walletAssets >= maxUint256) throw new Error('An exact wallet transfer is required.')
  if (swap.srcAmount !== walletAssets + flashAssets) throw new Error('Swap quote is stale: it does not sell wallet + flash assets.')
  if (flashAssets > position.market.liquidity) throw new Error('Borrow exceeds market liquidity.')

  const borrowShares = position.market.toBorrowShares(flashAssets, 'Up')
  const finalPosition = simulate(
    () => cloneAccrualPosition(position).supplyCollateral(swap.minDstAmount).borrow(flashAssets, 0n).position,
    'Resulting position would be liquidatable at the minimum swap output.',
  )

  const callback: Action[] = [
    { type: 'erc20Transfer', args: [marketParams.loanToken, paraswapAdapter, maxUint256, generalAdapter1, false] },
    { type: 'paraswapSell', args: [swap.augustus, swap.callData, swap.srcToken, swap.dstToken, true, swap.offsets, generalAdapter1, false] },
    { type: 'morphoSupplyCollateral', args: [marketParams, maxUint256, parameters.account, [], false] },
    {
      type: 'morphoBorrow',
      args: [marketParams, flashAssets, 0n, computeMinSharePriceE27({ shares: borrowShares, previewAssets: flashAssets, slippageBps: parameters.borrowSlippageBps }), generalAdapter1, false],
    },
  ]
  const body: Action[] = []
  if (walletAssets > 0n) body.push({ type: 'erc20TransferFrom', args: [marketParams.loanToken, walletAssets, generalAdapter1, false] })
  body.push({ type: 'morphoFlashLoan', args: [marketParams.loanToken, flashAssets, callback, false] })

  const { authorization, actions } = wrapWithAuthorization(parameters, body, [marketParams.loanToken, marketParams.collateralToken])
  return {
    authorization,
    actions,
    finalPosition,
    flashAssets,
    summary: { walletAssets, flashAssets, minCollateralIn: swap.minDstAmount, quotedCollateralIn: swap.quotedDstAmount },
  }
}

/**
 * Deleverage through a swap: flash-borrow loan token, repay debt, withdraw collateral straight to the
 * ParaswapAdapter, sell it for loan token back to GeneralAdapter1, repay the flash loan and sweep the rest.
 */
export function buildSwapDeleveragePlan(parameters: CommonParameters & {
  /** Collateral withdrawn and sold. */
  collateralAssets: bigint
  swap: SwapSellQuote
  /** Extra flash size over the outstanding debt when repaying in full (covers accrual until inclusion). */
  flashBufferBps: bigint
  repaySlippageBps: bigint
}): SwapPlan {
  const { marketParams, position, collateralAssets, swap } = parameters
  const { generalAdapter1, paraswapAdapter } = addresses(parameters.chainId)
  assertSwap(swap, marketParams.collateralToken, marketParams.loanToken)
  if (collateralAssets <= 0n || collateralAssets > position.collateral) throw new Error('Collateral to sell must be between 0 and your collateral.')
  if (swap.srcAmount !== collateralAssets) throw new Error('Swap quote is stale: it does not sell the requested collateral.')

  const debt = position.borrowAssets
  const fullRepay = swap.minDstAmount >= debt
  const flashAssets = fullRepay
    ? MathLib.min(MathLib.wMulUp(debt, MathLib.WAD + parameters.flashBufferBps * 10n ** 14n), swap.minDstAmount)
    : swap.minDstAmount
  if (flashAssets <= 0n && debt > 0n) throw new Error('Nothing to repay.')

  const repayment = debt === 0n
    ? undefined
    : fullRepay ? position.repay(0n, position.borrowShares) : position.repay(flashAssets, 0n)
  const finalPosition = simulate(
    () => (repayment?.position ?? position).withdrawCollateral(collateralAssets),
    'Withdrawing this much collateral would leave the position liquidatable.',
  )

  const callback: Action[] = []
  if (repayment) {
    callback.push(
      buildRepayAction(parameters, {
        repayAssets: repayment.assets, repayShares: repayment.shares, borrowSharesAfter: repayment.position.borrowShares,
      }),
      { type: 'morphoWithdrawCollateral', args: [marketParams, collateralAssets, paraswapAdapter, false] },
    )
  } else {
    // GA1 rejects repay-all on zero shares. Withdrawing all live collateral forces
    // Morpho's health check to reject any new debt. Sell only the confirmed amount.
    callback.push(
      { type: 'morphoWithdrawCollateral', args: [marketParams, maxUint256, generalAdapter1, false] },
      { type: 'erc20Transfer', args: [marketParams.collateralToken, paraswapAdapter, collateralAssets, generalAdapter1, false] },
    )
    if (finalPosition.collateral > 0n) {
      callback.push({ type: 'morphoSupplyCollateral', args: [marketParams, maxUint256, parameters.account, [], false] })
    }
  }
  callback.push({ type: 'paraswapSell', args: [swap.augustus, swap.callData, swap.srcToken, swap.dstToken, true, swap.offsets, generalAdapter1, false] })
  const body: Action[] = repayment
    ? [{ type: 'morphoFlashLoan', args: [marketParams.loanToken, flashAssets, callback, false] }]
    : callback

  const { authorization, actions } = wrapWithAuthorization(parameters, body, [marketParams.loanToken, marketParams.collateralToken])
  return {
    authorization,
    actions,
    finalPosition,
    flashAssets: debt > 0n ? flashAssets : 0n,
    summary: { collateralAssets, minLoanOut: swap.minDstAmount, quotedLoanOut: swap.quotedDstAmount, debtBefore: debt },
  }
}
