import { formatUnits, parseUnits } from 'viem'
import { AccrualPosition } from '@morpho-org/blue-sdk'
import {
  type DepositFlashAssetKind,
  type MorphoBundlerDepositAssetRoute,
  type RedeemFlashAssetKind,
  quoteDepositAssetOutFromLoanToken,
  type RepayMode,
  requiredLoanTokenForDepositAssetOut,
} from '../../../sdk/morphoBundlerOfficial.js'
import { type BuilderMode, type BaseSnapshot, type VaultSnapshot } from './types'
import { parseOptionalTokenAmount, parseBps } from './utils'

/** Decimals of the asset deposited into the vault: the loan token for direct routes, scaled up by the PSM factor otherwise. */
export function depositAssetDecimals(route: MorphoBundlerDepositAssetRoute | undefined, loanTokenDecimals: number) {
  if (!route || route.kind === 'direct') return loanTokenDecimals
  return loanTokenDecimals + route.to18ConversionFactor.toString().length - 1
}

export function resolveDepositSizing(parameters: {
  flashAssetKind: DepositFlashAssetKind
  walletAssets: string
  flashAssets: string
  totalDepositAssets: string
  finalBorrowAssets: string
  depositAssetRoute?: MorphoBundlerDepositAssetRoute
  snapshot: Pick<
    BaseSnapshot,
    | 'borrowAssets'
    | 'collateralTokenDecimals'
    | 'collateralTokenSymbol'
    | 'loanTokenDecimals'
    | 'loanTokenSymbol'
    | 'maxWrappedFlashLoanShares'
    | 'walletLoanTokenBalance'
    | 'walletLoanTokenAllowanceToAdapter'
    | 'maxFlashLoanAssets'
  >
  vaultSnapshot?: Pick<
    VaultSnapshot,
    | 'wrappedFlashLoanRequestedShares'
    | 'wrappedFlashLoanShares'
    | 'wrappedFlashLoanRedeemAssets'
    | 'wrappedFlashLoanRepaymentAssets'
  >
  loanTokenDecimals: string | number
  vaultAssetSymbol: string
}) {
  const loanTokenDecimals = Number(parameters.loanTokenDecimals)
  const flashAssetDecimals =
    parameters.flashAssetKind === 'vault-shares'
      ? parameters.snapshot.collateralTokenDecimals
      : loanTokenDecimals
  const flashAssetSymbol =
    parameters.flashAssetKind === 'vault-shares'
      ? parameters.snapshot.collateralTokenSymbol
      : parameters.snapshot.loanTokenSymbol
  const walletAssetsInput = parseOptionalTokenAmount({
    value: parameters.walletAssets,
    label: 'Wallet loan-token usage',
    decimals: loanTokenDecimals,
  })
  const flashAssetsInput = parseOptionalTokenAmount({
    value: parameters.flashAssets,
    label: parameters.flashAssetKind === 'vault-shares' ? 'Flash loan shares' : 'Flash loan size',
    decimals: flashAssetDecimals,
  })
  // Deposit amounts are denominated in the vault asset (e.g. 18-decimal USDS behind a USDC LitePSM).
  const depositDecimals = depositAssetDecimals(parameters.depositAssetRoute, loanTokenDecimals)
  const totalDepositAssetsInput = parseOptionalTokenAmount({
    value: parameters.totalDepositAssets,
    label: 'Final deposit amount',
    decimals: depositDecimals,
  })
  const finalBorrowAssetsInput = parseOptionalTokenAmount({
    value: parameters.finalBorrowAssets,
    label: 'Final borrow amount',
    decimals: loanTokenDecimals,
  })

  let flashAssets = flashAssetsInput ?? 0n
  let flashLoanCollateralAssets = 0n
  let flashLoanRepaymentAssets = 0n
  const maxFlashAssetsAvailable =
    parameters.flashAssetKind === 'vault-shares'
      ? parameters.snapshot.maxWrappedFlashLoanShares
      : parameters.snapshot.maxFlashLoanAssets

  if (parameters.flashAssetKind === 'vault-shares' && flashAssets > 0n) {
    if (!parameters.vaultSnapshot) {
      throw new Error('Vault wrapped-share flash preview is not ready yet.')
    }
    if (parameters.vaultSnapshot.wrappedFlashLoanRequestedShares !== flashAssets) {
      throw new Error('Vault wrapped-share flash preview is updating. Please wait a moment and retry.')
    }
    if (parameters.vaultSnapshot.wrappedFlashLoanShares < flashAssets) {
      throw new Error(
        `Flash loan shares exceed Morpho's available wrapped-share liquidity. Max available is ${formatUnits(
          maxFlashAssetsAvailable,
          parameters.snapshot.collateralTokenDecimals,
        )} ${parameters.snapshot.collateralTokenSymbol}.`,
      )
    }

    flashAssets = parameters.vaultSnapshot.wrappedFlashLoanShares
    flashLoanCollateralAssets = parameters.vaultSnapshot.wrappedFlashLoanRedeemAssets
    flashLoanRepaymentAssets = parameters.vaultSnapshot.wrappedFlashLoanRepaymentAssets
  }

  let totalDepositAssets: bigint
  let autoDerivedTotalDepositAssets = false

  if (totalDepositAssetsInput != null) {
    totalDepositAssets = totalDepositAssetsInput
  } else {
    if (walletAssetsInput == null && flashAssetsInput == null) {
      throw new Error('Set Final deposit amount, or provide Wallet loan-token usage / Flash loan helper so the deposit size can be derived.')
    }

    const autoLoanTokenFunding =
      parameters.flashAssetKind === 'vault-shares'
        ? walletAssetsInput ?? 0n
        : (walletAssetsInput ?? 0n) + (flashAssetsInput ?? 0n)
    totalDepositAssets =
      flashLoanCollateralAssets +
      quoteDepositAssetOutFromLoanToken({
        route: parameters.depositAssetRoute,
        loanTokenAmount: autoLoanTokenFunding,
      })
    autoDerivedTotalDepositAssets = true
  }

  if (totalDepositAssets <= 0n) {
    throw new Error(`Final deposit amount must be greater than zero ${parameters.vaultAssetSymbol}.`)
  }
  if (parameters.flashAssetKind === 'vault-shares' && flashLoanCollateralAssets > totalDepositAssets) {
    throw new Error(
      `Flash loan shares already represent ${formatUnits(
        flashLoanCollateralAssets,
        depositDecimals,
      )} ${parameters.vaultAssetSymbol}, which exceeds the requested Final deposit amount.`,
    )
  }

  const routedDepositAssets =
    parameters.flashAssetKind === 'vault-shares'
      ? totalDepositAssets - flashLoanCollateralAssets
      : totalDepositAssets
  const requiredLoanTokenForDeposit = requiredLoanTokenForDepositAssetOut({
    route: parameters.depositAssetRoute,
    depositAssetAmount: routedDepositAssets,
  })

  let walletAssets = walletAssetsInput
  let autoDerivedWalletAssets = false
  let autoDerivedFlashAssets = false

  if (parameters.flashAssetKind === 'vault-shares') {
    if (walletAssets == null) {
      autoDerivedWalletAssets = true

      let preferredWalletAssets = requiredLoanTokenForDeposit
      const maxWalletAssets =
        parameters.snapshot.walletLoanTokenBalance < parameters.snapshot.walletLoanTokenAllowanceToAdapter
          ? parameters.snapshot.walletLoanTokenBalance
          : parameters.snapshot.walletLoanTokenAllowanceToAdapter
      if (preferredWalletAssets > maxWalletAssets) {
        preferredWalletAssets = maxWalletAssets
      }

      walletAssets = preferredWalletAssets
    }

    if (flashAssetsInput == null) {
      autoDerivedFlashAssets = true
    }
  } else if (walletAssets != null && flashAssetsInput != null) {
    // Both helper fields are explicit. Final deposit can exceed initial routed capital when loop mode redeposits borrowed assets.
  } else if (walletAssets != null) {
    if (walletAssets > requiredLoanTokenForDeposit) {
      throw new Error('Wallet loan-token usage cannot exceed the loan-token input required for Final deposit amount.')
    }
    flashAssets = requiredLoanTokenForDeposit - walletAssets
    autoDerivedFlashAssets = true
  } else if (flashAssetsInput != null) {
    if (flashAssets > requiredLoanTokenForDeposit) {
      throw new Error('Flash loan size cannot exceed the loan-token input required for Final deposit amount.')
    }
    walletAssets = requiredLoanTokenForDeposit - flashAssets
    autoDerivedWalletAssets = true
  } else {
    autoDerivedWalletAssets = true
    autoDerivedFlashAssets = true

    let preferredWalletAssets = requiredLoanTokenForDeposit
    const maxWalletAssets =
      parameters.snapshot.walletLoanTokenBalance < parameters.snapshot.walletLoanTokenAllowanceToAdapter
        ? parameters.snapshot.walletLoanTokenBalance
        : parameters.snapshot.walletLoanTokenAllowanceToAdapter
    if (preferredWalletAssets > maxWalletAssets) {
      preferredWalletAssets = maxWalletAssets
    }

    walletAssets = preferredWalletAssets
    flashAssets = requiredLoanTokenForDeposit - walletAssets

    if (flashAssets > parameters.snapshot.maxFlashLoanAssets) {
      let balanceCappedWalletAssets = maxWalletAssets
      if (balanceCappedWalletAssets > 0n) {
        const walletNeededForMaxFlash =
          requiredLoanTokenForDeposit > parameters.snapshot.maxFlashLoanAssets
            ? requiredLoanTokenForDeposit - parameters.snapshot.maxFlashLoanAssets
            : 0n
        if (walletNeededForMaxFlash < balanceCappedWalletAssets) {
          balanceCappedWalletAssets = walletNeededForMaxFlash
        }
      }
      walletAssets = balanceCappedWalletAssets
      flashAssets = requiredLoanTokenForDeposit - walletAssets
    }
  }

  if (walletAssets == null) {
    throw new Error('Failed to resolve the deposit sizing inputs.')
  }
  if (parameters.flashAssetKind === 'vault-shares') {
    if (walletAssets <= 0n && flashAssets <= 0n) {
      throw new Error('Wallet loan-token usage or Flash loan shares must be greater than zero to bootstrap the leverage path.')
    }
  } else if (walletAssets + flashAssets <= 0n) {
    throw new Error('Wallet loan-token usage plus Flash loan size must be greater than zero to bootstrap the deposit loop.')
  }
  if (
    walletAssets > 0n &&
    quoteDepositAssetOutFromLoanToken({
      route: parameters.depositAssetRoute,
      loanTokenAmount: walletAssets,
    }) <= 0n
  ) {
    throw new Error(
      `Wallet loan-token usage is too small to produce any ${parameters.vaultAssetSymbol} through the deposit route.`,
    )
  }

  const minimumFinalBorrowAssets =
    parameters.flashAssetKind === 'vault-shares'
      ? (() => {
          const requiredAdditionalBorrow =
            requiredLoanTokenForDeposit + flashLoanRepaymentAssets > walletAssets
              ? requiredLoanTokenForDeposit + flashLoanRepaymentAssets - walletAssets
              : 0n
          return parameters.snapshot.borrowAssets + requiredAdditionalBorrow
        })()
      : (() => {
          const minimumFinalBorrowAssetsForFlashRepayment = parameters.snapshot.borrowAssets + flashAssets
          const additionalLoanTokenRequiredForDeposit =
            requiredLoanTokenForDeposit > walletAssets ? requiredLoanTokenForDeposit - walletAssets : 0n
          const minimumFinalBorrowAssetsForFunding =
            parameters.snapshot.borrowAssets + additionalLoanTokenRequiredForDeposit
          return minimumFinalBorrowAssetsForFlashRepayment > minimumFinalBorrowAssetsForFunding
            ? minimumFinalBorrowAssetsForFlashRepayment
            : minimumFinalBorrowAssetsForFunding
        })()
  const finalBorrowAssets = finalBorrowAssetsInput ?? minimumFinalBorrowAssets
  const additionalBorrowTarget = finalBorrowAssets - parameters.snapshot.borrowAssets

  if (finalBorrowAssets < minimumFinalBorrowAssets) {
    throw new Error(
      `Final borrow amount must be at least ${formatUnits(
        minimumFinalBorrowAssets,
        parameters.snapshot.loanTokenDecimals,
      )} ${parameters.snapshot.loanTokenSymbol} so the flash helper can be repaid and the requested final deposit can be funded.`,
    )
  }

  const maxFundableLoanToken =
    parameters.flashAssetKind === 'vault-shares'
      ? walletAssets + additionalBorrowTarget > flashLoanRepaymentAssets
        ? walletAssets + additionalBorrowTarget - flashLoanRepaymentAssets
        : 0n
      : walletAssets + additionalBorrowTarget
  const maxFundableDepositAssets =
    (parameters.flashAssetKind === 'vault-shares' ? flashLoanCollateralAssets : 0n) +
    quoteDepositAssetOutFromLoanToken({
      route: parameters.depositAssetRoute,
      loanTokenAmount: maxFundableLoanToken,
    })
  if (totalDepositAssets > maxFundableDepositAssets) {
    throw new Error(
      `Final deposit amount exceeds what the requested wallet loan-token usage plus final additional borrow can fund through the deposit route. Max deposit with these inputs is ${formatUnits(
        maxFundableDepositAssets,
        parameters.snapshot.loanTokenDecimals,
      )} ${parameters.snapshot.loanTokenSymbol}.`,
    )
  }
  if (walletAssets > parameters.snapshot.walletLoanTokenBalance) {
    throw new Error(
      `Wallet loan-token usage exceeds the connected wallet balance. Available balance is ${formatUnits(
        parameters.snapshot.walletLoanTokenBalance,
        parameters.snapshot.loanTokenDecimals,
      )} ${parameters.snapshot.loanTokenSymbol}.`,
    )
  }
  if (walletAssets > parameters.snapshot.walletLoanTokenAllowanceToAdapter) {
    throw new Error(
      `Wallet loan-token usage exceeds the current GeneralAdapter1 allowance. Available allowance is ${formatUnits(
        parameters.snapshot.walletLoanTokenAllowanceToAdapter,
        parameters.snapshot.loanTokenDecimals,
      )} ${parameters.snapshot.loanTokenSymbol}.`,
    )
  }
  return {
    flashAssetKind: parameters.flashAssetKind,
    walletAssets,
    flashAssets,
    flashLoanCollateralAssets,
    flashLoanRepaymentAssets,
    flashAssetDecimals,
    flashAssetSymbol,
    maxFlashAssetsAvailable,
    totalDepositAssets,
    requiredLoanTokenForDeposit,
    finalBorrowAssets,
    targetBorrowAssets: finalBorrowAssets,
    autoDerivedWalletAssets,
    autoDerivedFlashAssets,
    autoDerivedTotalDepositAssets,
  }
}

export function readWithdrawShares(parameters: {
  withdrawAllCollateral: boolean
  withdrawCollateralAssets: string
  collateralTokenDecimals: string
  collateralFromSnapshot?: bigint
}) {
  if (parameters.withdrawAllCollateral) return parameters.collateralFromSnapshot ?? 0n
  if (!parameters.withdrawCollateralAssets.trim()) return 0n
  return parseUnits(parameters.withdrawCollateralAssets, Number(parameters.collateralTokenDecimals))
}

export function resolveRequestedRedeemRepay(parameters: {
  snapshot: Pick<BaseSnapshot, 'borrowAssets' | 'estimatedFullRepayAssets' | 'loanTokenDecimals'>
  repayAssets: string
}) {
  const repayInput = parameters.repayAssets.trim()
  const parsedRepayAssets =
    repayInput === ''
      ? undefined
      : parseUnits(repayInput, Number(parameters.snapshot.loanTokenDecimals))
  const isFullRepay =
    parsedRepayAssets == null || parsedRepayAssets >= parameters.snapshot.borrowAssets

  return {
    repayMode: (isFullRepay ? 'full-shares' : 'exact-assets') as RepayMode,
    repayAssets: isFullRepay
      ? parameters.snapshot.estimatedFullRepayAssets
      : parsedRepayAssets ?? 0n,
  }
}

export function getRedeemFlashLoanTargetAssets(parameters: {
  snapshot: Pick<BaseSnapshot, 'borrowAssets' | 'estimatedFullRepayAssets' | 'loanTokenDecimals'>
  repayAssets: string
  flashBufferBps: string
}) {
  const repay = resolveRequestedRedeemRepay({
    snapshot: parameters.snapshot,
    repayAssets: parameters.repayAssets,
  })
  return applyBpsBuffer(repay.repayAssets, parseBps(parameters.flashBufferBps))
}

export function applyBpsBuffer(value: bigint, bps: bigint) {
  if (bps < 0n) throw new Error('Buffer bps cannot be negative.')
  return (value * (10_000n + bps) + 9_999n) / 10_000n
}

export function clampFlashAssets(requested: bigint, maxAvailable: bigint) {
  return requested < maxAvailable ? requested : maxAvailable
}

export function resolveRedeemSizing({
  builderMode, baseSnapshot, vaultSnapshot, repayAssets,
  withdrawCollateralAssets, flashBufferBps, redeemFlashAssetKind, loanTokenDecimals,
}: {
  builderMode: BuilderMode
  baseSnapshot: BaseSnapshot | null
  vaultSnapshot: VaultSnapshot | null
  repayAssets: string
  withdrawCollateralAssets: string
  flashBufferBps: string
  redeemFlashAssetKind: RedeemFlashAssetKind
  loanTokenDecimals: string
}) {
  const empty = {
    resolvedRepayMode: 'full-shares' as RepayMode,
    resolvedRepayAssets: 0n,
    resolvedFlashAssets: 0n,
    resolvedFlashLoanTokenAssets: 0n,
    resolvedFlashRepaymentAssets: 0n,
    resolvedFlashAssetDecimals: Number(loanTokenDecimals),
    resolvedFlashAssetSymbol: 'Flash asset',
    maxFlashAssetsAvailable: 0n,
    resolvedWithdrawAll: true,
    maxSafeWithdrawAfterRepay: null,
    ltvAfter: null,
    healthAfter: null,
    error: '',
  }
  if (builderMode !== 'redeem' || !baseSnapshot) return empty
  try {
    const requestedRepay = resolveRequestedRedeemRepay({
      snapshot: baseSnapshot,
      repayAssets,
    })
    const repayValue = requestedRepay.repayAssets
    const resolvedRepayMode = requestedRepay.repayMode
    const flashLoanTargetAssets = getRedeemFlashLoanTargetAssets({
      snapshot: baseSnapshot,
      repayAssets,
      flashBufferBps,
    })

    let resolvedFlashAssets = 0n
    let resolvedFlashLoanTokenAssets = 0n
    let resolvedFlashRepaymentAssets = 0n
    let resolvedFlashAssetDecimals = baseSnapshot.loanTokenDecimals
    let resolvedFlashAssetSymbol = baseSnapshot.loanTokenSymbol
    let maxFlashAssetsAvailable = baseSnapshot.maxFlashLoanAssets

    if (redeemFlashAssetKind === 'vault-shares') {
      resolvedFlashAssetDecimals = baseSnapshot.collateralTokenDecimals
      resolvedFlashAssetSymbol = baseSnapshot.collateralTokenSymbol
      maxFlashAssetsAvailable = baseSnapshot.maxWrappedFlashLoanShares

      if (!vaultSnapshot) {
        throw new Error('Vault wrapped-flash preview is not ready yet.')
      }
      if (vaultSnapshot.wrappedFlashLoanTargetAssets !== flashLoanTargetAssets) {
        throw new Error('Vault wrapped-flash preview is updating. Please wait a moment and retry.')
      }

      resolvedFlashAssets = vaultSnapshot.wrappedFlashLoanShares
      resolvedFlashLoanTokenAssets = vaultSnapshot.wrappedFlashLoanRedeemAssets
      resolvedFlashRepaymentAssets = vaultSnapshot.wrappedFlashLoanRepaymentAssets
    } else {
      resolvedFlashAssets = clampFlashAssets(flashLoanTargetAssets, baseSnapshot.maxFlashLoanAssets)
      resolvedFlashLoanTokenAssets = resolvedFlashAssets
      resolvedFlashRepaymentAssets = resolvedFlashAssets
    }

    // Simulate position after repay to get max safe withdraw
    let afterRepayPosition: AccrualPosition
    if (resolvedRepayMode === 'full-shares') {
      afterRepayPosition = baseSnapshot.accrualPosition.repay(0n, baseSnapshot.borrowShares).position
    } else if (repayValue > 0n) {
      afterRepayPosition = baseSnapshot.accrualPosition.repay(repayValue, 0n).position
    } else {
      afterRepayPosition = baseSnapshot.accrualPosition
    }

    const rawMax = afterRepayPosition.withdrawableCollateral ?? 0n
    const maxSafeWithdrawAfterRepay = rawMax < baseSnapshot.collateral ? rawMax : baseSnapshot.collateral

    // Parse withdraw input — empty means full collateral
    const withdrawInput = withdrawCollateralAssets.trim()
    const withdrawValue = withdrawInput === ''
      ? baseSnapshot.collateral
      : parseUnits(withdrawInput, baseSnapshot.collateralTokenDecimals)
    const resolvedWithdrawAll = withdrawValue >= baseSnapshot.collateral

    // Compute LTV / health after repay + withdraw
    let ltvAfter: bigint | null = null
    let healthAfter: bigint | null = null
    try {
      if (resolvedRepayMode === 'full-shares' && resolvedWithdrawAll) {
        ltvAfter = 0n
        healthAfter = null
      } else if (withdrawValue > 0n && withdrawValue <= baseSnapshot.collateral) {
        const afterWithdraw = afterRepayPosition.withdrawCollateral(withdrawValue)
        ltvAfter = afterWithdraw.ltv ?? null
        healthAfter = afterWithdraw.healthFactor ?? null
      } else {
        ltvAfter = afterRepayPosition.ltv ?? null
        healthAfter = afterRepayPosition.healthFactor ?? null
      }
    } catch { /* leave null */ }

    return {
      resolvedRepayMode,
      resolvedRepayAssets: repayValue,
      resolvedFlashAssets,
      resolvedFlashLoanTokenAssets,
      resolvedFlashRepaymentAssets,
      resolvedFlashAssetDecimals,
      resolvedFlashAssetSymbol,
      maxFlashAssetsAvailable,
      resolvedWithdrawAll,
      maxSafeWithdrawAfterRepay,
      ltvAfter,
      healthAfter,
      error: '',
    }
  } catch (error) {
    return { ...empty, error: error instanceof Error ? error.message : 'Failed to compute redeem sizing.' }
  }
}
