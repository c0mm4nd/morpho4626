import { batchRepayment } from '../tx/atomic'
import { MarketUtils, MathLib, type AccrualPosition, type MarketParams } from '@morpho-org/blue-sdk'
import { blueAbi } from '@morpho-org/blue-sdk-viem'
import { erc20Abi, formatUnits, type Abi, type Address } from 'viem'
import type { ActionPlan } from '../tx/guarded'
import { revokeRemaining } from '../lending/common'
import { risk } from '../tx/health'
import { borrowOutcome } from '../tx/outcomes'
import type { TxStep } from '@/lib/tx/useTxFlow'
import { cloneAccrualPosition } from '../../../sdk/morphoBundlerOfficial.js'

export type MarketAction = 'supply' | 'withdraw' | 'supplyCollateral' | 'withdrawCollateral' | 'borrow' | 'repay'

export const marketActionLabels: Record<MarketAction, string> = {
  supply: 'Supply',
  withdraw: 'Withdraw',
  supplyCollateral: 'Add collateral',
  withdrawCollateral: 'Remove collateral',
  borrow: 'Borrow',
  repay: 'Repay',
}

/** Repaying all debt by shares needs a small allowance buffer for interest accrued until inclusion. */
export const REPAY_ALLOWANCE_BUFFER_BPS = 10n

export function toMarketParamsStruct(params: MarketParams) {
  return {
    loanToken: params.loanToken,
    collateralToken: params.collateralToken,
    oracle: params.oracle,
    irm: params.irm,
    lltv: params.lltv,
  }
}

export type MarketActionInput = {
  action: MarketAction
  position: AccrualPosition
  user: Address
  morpho: Address
  amount: bigint
  /** True when the user pressed MAX; withdraw/repay then operate on shares to leave no dust. */
  isMax: boolean
  loanBalance?: bigint
  collateralBalance?: bigint
}

export type MarketActionPlan = ActionPlan & {
  warning?: boolean
  next?: AccrualPosition
}

export function blueBorrow(position: Pick<AccrualPosition, 'borrowAssets' | 'borrowShares'>, principal: bigint, debtAfter: bigint) {
  return { borrow: borrowOutcome(position.borrowAssets, principal, debtAfter), scaledPrincipal: position.borrowShares, debtAfter }
}

/** Upper bound the MAX button fills for each action. */
export function maxAmount(action: MarketAction, position: AccrualPosition, loanBalance = 0n, collateralBalance = 0n) {
  const market = position.market
  switch (action) {
    case 'supply': return loanBalance
    case 'withdraw': return MathLib.min(position.supplyAssets, market.liquidity)
    case 'supplyCollateral': return collateralBalance
    case 'withdrawCollateral': return position.borrowShares === 0n ? position.collateral : position.withdrawableCollateral ?? 0n
    case 'borrow': return position.maxBorrowableAssets ?? 0n
    case 'repay': return MathLib.min(position.borrowAssets, loanBalance)
  }
}

export function planMarketAction(input: MarketActionInput): MarketActionPlan {
  const { action, position, user, morpho, amount, isMax } = input
  const market = position.market
  const params = toMarketParamsStruct(market.params)
  const call = (functionName: string, args: readonly unknown[], label: string): TxStep => ({
    kind: 'call', label, call: { address: morpho, abi: blueAbi as Abi, functionName, args },
  })
  const loanBalance = input.loanBalance ?? 0n
  const collateralBalance = input.collateralBalance ?? 0n
  if (amount <= 0n) return { steps: [], error: undefined }

  try {
    switch (action) {
      case 'supply': {
        if (amount > loanBalance) return { steps: [], error: 'Exceeds wallet balance' }
        return {
          next: position.supply(amount, 0n).position,
          steps: [
            { kind: 'approve', label: 'Approve loan token', token: market.params.loanToken, spender: morpho, amount },
            call('supply', [params, amount, 0n, user, '0x'], 'Supply'),
          ],
        }
      }
      case 'withdraw': {
        const fullExit = isMax && amount >= position.supplyAssets
        if (amount > position.supplyAssets) return { steps: [], error: 'Exceeds supplied amount' }
        if (amount > market.liquidity) return { steps: [], error: 'Exceeds available market liquidity' }
        const next = fullExit ? position.withdraw(0n, position.supplyShares).position : position.withdraw(amount, 0n).position
        return {
          next,
          steps: [fullExit
            ? call('withdraw', [params, 0n, position.supplyShares, user, user], 'Withdraw all')
            : call('withdraw', [params, amount, 0n, user, user], 'Withdraw')],
        }
      }
      case 'supplyCollateral': {
        if (amount > collateralBalance) return { steps: [], error: 'Exceeds wallet balance' }
        return {
          next: cloneAccrualPosition(position).supplyCollateral(amount),
          steps: [
            { kind: 'approve', label: 'Approve collateral', token: market.params.collateralToken, spender: morpho, amount },
            call('supplyCollateral', [params, amount, user, '0x'], 'Add collateral'),
          ],
        }
      }
      case 'withdrawCollateral': {
        if (amount > position.collateral) return { steps: [], error: 'Exceeds deposited collateral' }
        const next = position.withdrawCollateral(amount)
        if (next.isHealthy === false) return { steps: [], next, error: 'Position would become liquidatable' }
        return risk({
          next, health: next.healthFactor,
          steps: [call('withdrawCollateral', [params, amount, user, user], 'Remove collateral')],
        })
      }
      case 'borrow': {
        if (amount > market.liquidity) return { steps: [], error: 'Exceeds available market liquidity' }
        const next = position.borrow(amount, 0n).position
        if (next.isHealthy === false) return { steps: [], next, error: 'Exceeds borrow capacity (LLTV)' }
        return risk({
          next, health: next.healthFactor, assetsReceived: amount, ...blueBorrow(position, amount, next.borrowAssets),
          steps: [call('borrow', [params, amount, 0n, user, user], 'Borrow')],
        })
      }
      case 'repay': {
        const fullRepay = isMax && amount >= position.borrowAssets
        if (amount > position.borrowAssets) return { steps: [], error: 'Exceeds outstanding debt' }
        // Repaying by shares settles interest accrued until inclusion, so the approval carries a small buffer,
        // capped by the wallet balance (any unused remainder is at most REPAY_ALLOWANCE_BUFFER_BPS of the debt).
        const owed = market.toBorrowAssets(position.borrowShares, 'Up')
        const required = fullRepay
          ? MathLib.max(owed, MathLib.min(MathLib.wMulDown(owed, MathLib.WAD + REPAY_ALLOWANCE_BUFFER_BPS * 10n ** 14n), loanBalance))
          : amount
        if (required > loanBalance) return { steps: [], error: 'Exceeds wallet balance' }
        const next = fullRepay ? position.repay(0n, position.borrowShares).position : position.repay(amount, 0n).position
        const steps: TxStep[] = [
          { kind: 'approve', label: 'Approve loan token', token: market.params.loanToken, spender: morpho, amount: required },
          fullRepay
            ? call('repay', [params, 0n, position.borrowShares, user, '0x'], 'Repay all')
            : call('repay', [params, amount, 0n, user, '0x'], 'Repay'),
          ...(fullRepay ? [revokeRemaining(market.params.loanToken, morpho)] : []),
        ]
        if (!fullRepay) return { next, steps }
        const [payment] = batchRepayment(steps)
        // Both Blue and Moolah encode a share count. A later loan can add
        // shares that a direct repayment cannot see until the receipt.
        payment.checkDebt = async (client, blockNumber) => {
          const [, remaining] = await client.readContract({ address: morpho, abi: blueAbi,
            functionName: 'position', args: [market.id, user], blockNumber })
            .catch(() => { throw Error('Remaining debt unverified. Check your position before repaying again.') })
          if (!remaining) return
          const token = { address: params.loanToken, abi: erc20Abi, blockNumber }
          // Repay accrued the market at this block. Keep the exact share count
          // visible even if the asset conversion or token metadata is unavailable.
          const amount = await Promise.all([
            client.readContract({ address: morpho, abi: blueAbi, functionName: 'market', args: [market.id], blockNumber }),
            client.readContract({ ...token, functionName: 'decimals' }),
            client.readContract({ ...token, functionName: 'symbol' }),
          ]).then(([[,, totalBorrowAssets, totalBorrowShares], decimals, symbol]) =>
            formatUnits(MarketUtils.toBorrowAssets(remaining, { totalBorrowAssets, totalBorrowShares }, 'Up'), decimals) + ' ' + symbol)
            .catch(() => remaining + ' borrow shares')
          throw Error('Confirmed shares repaid, but debt remains (' + amount + '). Review the balance and repay again.')
        }
        return { next, steps: [payment] }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/insufficient collateral/i.test(message)) return { steps: [], error: 'Position would become liquidatable' }
    if (/insufficient liquidity/i.test(message)) return { steps: [], error: 'Exceeds available market liquidity' }
    return { steps: [], error: message }
  }
}
