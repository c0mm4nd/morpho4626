import { type Address, type Hex } from 'viem'
import { AccrualPosition, type Market } from '@morpho-org/blue-sdk'
import {
  type DepositFlashAssetKind,
  type MarketParams,
  type MorphoBundlerDepositAssetRoute,
  type MorphoBundlerDepositPlan,
  type MorphoBundlerRedeemPlan,
} from '../../../sdk/morphoBundlerOfficial.js'
import { type BundlerExecutionPlan } from './depositFunding'

export type BuilderMode = 'redeem' | 'deposit'

export type BaseSnapshot = {
  marketId: Hex
  market: Market
  accrualPosition: AccrualPosition
  marketParams: MarketParams
  borrowShares: bigint
  borrowAssets: bigint
  collateral: bigint
  estimatedFullRepayAssets: bigint
  morphoNonce: bigint
  isBundlerAuthorized: boolean
  bundler3: Address
  generalAdapter1: Address
  loanTokenSymbol: string
  collateralTokenSymbol: string
  loanTokenDecimals: number
  collateralTokenDecimals: number
  maxFlashLoanAssets: bigint
  maxWrappedFlashLoanShares: bigint
  marketBorrowLiquidityAssets: bigint
  walletLoanTokenBalance: bigint
  walletLoanTokenAllowanceToAdapter: bigint
}

export type VaultSnapshot = {
  asset: Address | null
  assetSymbol: string | null
  assetDecimals: number | null
  depositAssetRoute: MorphoBundlerDepositAssetRoute | null
  previewRedeemAssets: bigint
  depositValue: bigint
  redeemCost: bigint
  redeemShares: bigint
  previewDepositShares: bigint
  depositAssets: bigint
  wrappedFlashLoanTargetAssets: bigint
  wrappedFlashLoanRequestedShares: bigint
  wrappedFlashLoanShares: bigint
  wrappedFlashLoanRedeemAssets: bigint
  wrappedFlashLoanRepaymentAssets: bigint
}

export type ResolvedMarketConfig = {
  marketId: Hex
  marketParams: MarketParams
  loanTokenDecimals: number
  collateralTokenDecimals: number
}

export type RedeemExecutionPreview = {
  kind: 'redeem'
  repayAssets: bigint
  repayShares: bigint
  requestedWithdrawCollateral: bigint
  maxSafeWithdrawAfterRepay: bigint | undefined
  afterRepayPosition: AccrualPosition
  afterWithdrawPosition: AccrualPosition | null
  withdrawError: string | null
  loopIterations?: number
  netLoanTokenOut?: bigint
  usedLoop?: boolean
}

export type DepositExecutionPreview = {
  kind: 'deposit'
  flashAssetKind: DepositFlashAssetKind
  walletAssetsIn: bigint
  currentBorrowAssets: bigint
  targetDepositAssets: bigint
  targetBorrowAssets: bigint
  flashAssets: bigint
  flashLoanCollateralAssets: bigint
  flashLoanRepaymentAssets: bigint
  initialDepositAssets: bigint
  totalDepositAssets: bigint
  previewDepositShares: bigint
  suppliedCollateralAssets: bigint
  additionalBorrowAssets: bigint
  maxSafeBorrowAfterInitialDeposit: bigint
  callbackBorrowLiquidityAfterFlash: bigint
  maxTargetBorrowAssetsAfterConstraints: bigint
  finalBorrowAssets: bigint
  netLoanTokenOut: bigint
  finalPosition: AccrualPosition
  loopEnabled: boolean
  iterationCount: number
  iterations: Array<{
    index: number
    depositAssets: bigint
    borrowAssets: bigint
    loanTokenBalanceAfter: bigint
  }>
  completed: boolean
  message?: string
}

export type DepositAutoLeveragePoint = {
  flashAssets: bigint
  targetBorrowAssets: bigint
  totalDepositAssets: bigint
  utilizationAfter: bigint
  previewDepositShares: bigint
}

export type DepositRiskConstraints = {
  maxLtvAfter?: bigint
  minHealthAfter?: bigint
}

export type ResolvedDepositSizing = {
  flashAssetKind: DepositFlashAssetKind
  walletAssets: bigint
  flashAssets: bigint
  flashLoanCollateralAssets: bigint
  flashLoanRepaymentAssets: bigint
  flashAssetDecimals: number
  flashAssetSymbol: string
  maxFlashAssetsAvailable: bigint
  totalDepositAssets: bigint
  requiredLoanTokenForDeposit: bigint
  finalBorrowAssets: bigint
  targetBorrowAssets: bigint
  autoDerivedWalletAssets: boolean
  autoDerivedFlashAssets: boolean
  autoDerivedTotalDepositAssets: boolean
}

export type DepositConstraintPreview = {
  maxTargetBorrowAssetsAtCurrentFlash: bigint
  maxFlashAssetsAtCurrentTarget: bigint
  maxSafeBorrowAfterInitialDeposit: bigint
  callbackBorrowLiquidityAfterFlash: bigint
  marketBorrowLiquidityAssets: bigint
}

export type ResolvedDepositStrategy = {
  requestedSizing: ResolvedDepositSizing
  solvedSizing: ResolvedDepositSizing
  requestedPlan: MorphoBundlerDepositPlan
  solvedPlan: MorphoBundlerDepositPlan
  autoAdjustedFlashAssets: boolean
  autoAdjustmentMessage?: string
}

export type ExecutionPreview = RedeemExecutionPreview | DepositExecutionPreview

export type DraftState = {
  error: string
  plan:
    | BundlerExecutionPlan<MorphoBundlerRedeemPlan>
    | BundlerExecutionPlan<MorphoBundlerDepositPlan>
    | null
  warnings: string[]
  authorizationDeadline?: bigint
  withdrawShares?: bigint
  minVaultSharePriceE27?: bigint
  maxVaultSharePriceE27?: bigint
  expectedRepayAssets?: bigint
  expectedBorrowAssets?: bigint
  targetBorrowAssets?: bigint
  previewAssets?: bigint
  previewShares?: bigint
  estimatedNetAssets?: bigint
  walletAssetsIn?: bigint
  executionPreview?: ExecutionPreview
}
