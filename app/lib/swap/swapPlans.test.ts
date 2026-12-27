import { AccrualPosition, getChainAddresses, Market, MarketParams } from '@morpho-org/blue-sdk'
import { maxUint256, type Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { buildSwapDeleveragePlan, buildSwapLeveragePlan, type SwapSellQuote } from '../../../sdk/morphoSwapLeverage.js'

const account = '0x1111111111111111111111111111111111111111' as Address
const loanToken = '0x2222222222222222222222222222222222222222' as Address
const collateralToken = '0x3333333333333333333333333333333333333333' as Address
const params = new MarketParams({
  loanToken, collateralToken,
  oracle: '0x4444444444444444444444444444444444444444', irm: '0x5555555555555555555555555555555555555555',
  lltv: 860000000000000000n,
})
const { bundler3 } = getChainAddresses(1)
const offsets = { exactAmount: 132n, limitAmount: 164n, quotedAmount: 196n }

// 1 collateral = 1 loan token, plenty of liquidity, no interest accrual (lastUpdate = now).
function position(collateral = 0n, borrowShares = 0n) {
  const market = new Market({
    params,
    totalSupplyAssets: 1_000_000n, totalSupplyShares: 1_000_000_000_000n,
    totalBorrowAssets: 100_000n, totalBorrowShares: 100_000_000_000n,
    price: 10n ** 36n, fee: 0n, lastUpdate: 1n,
  })
  return new AccrualPosition({ user: account, collateral, borrowShares, supplyShares: 0n }, market)
}

const quote = (src: Address, dst: Address, srcAmount: bigint, out: bigint): SwapSellQuote => ({
  augustus: '0x6A000F20005980200259B80c5102003040001068', callData: '0xdeadbeef',
  srcToken: src, dstToken: dst, srcAmount, quotedDstAmount: out, minDstAmount: (out * 9950n) / 10_000n, offsets,
})

const common = { chainId: 1, account, marketParams: params, authorizationNonce: 7n, authorizationDeadline: 10n ** 12n, autoRevoke: true }

describe('swap leverage plan', () => {
  it('flash-borrows, sells wallet + flash through the ParaswapAdapter, supplies and borrows the flash back', () => {
    const plan = buildSwapLeveragePlan({
      ...common, position: position(), walletAssets: 1_000n, flashAssets: 3_000n,
      swap: quote(loanToken, collateralToken, 4_000n, 4_000n), borrowSlippageBps: 30n,
    })
    expect(plan.actions.map((a) => a.type)).toEqual([
      'morphoSetAuthorizationWithSig', 'erc20TransferFrom', 'morphoFlashLoan', 'erc20Transfer', 'erc20Transfer', 'morphoSetAuthorizationWithSig',
    ])
    expect(plan.actions[1]).toMatchObject({ type: 'erc20TransferFrom', args: [loanToken, 1000n, bundler3.generalAdapter1, false] })
    const flash = plan.actions[2]!
    expect(flash.type === 'morphoFlashLoan' && flash.args[1]).toBe(3_000n)
    const callback = flash.type === 'morphoFlashLoan' ? flash.args[2] : []
    expect(callback.map((a) => a.type)).toEqual(['erc20Transfer', 'paraswapSell', 'morphoSupplyCollateral', 'morphoBorrow'])
    expect(callback[0]!.args[1]).toBe(bundler3.paraswapAdapter)
    expect(callback[1]!.type === 'paraswapSell' && callback[1]!.args[4]).toBe(true)
    expect(callback[3]!.type === 'morphoBorrow' && callback[3]!.args[1]).toBe(3_000n)
    expect(plan.authorization.authorize?.nonce).toBe(7n)
    expect(plan.authorization.revoke?.nonce).toBe(8n)
    expect(plan.finalPosition.collateral).toBe(3_980n)
    expect(plan.finalPosition.borrowAssets).toBeGreaterThanOrEqual(3_000n)
  })

  it('rejects stale quotes and liquidatable results', () => {
    const base = { ...common, position: position(), walletAssets: 1_000n, flashAssets: 3_000n, borrowSlippageBps: 30n }
    expect(() => buildSwapLeveragePlan({ ...base, walletAssets: maxUint256, swap: quote(loanToken, collateralToken, maxUint256, 1000n) })).toThrow(/exact wallet transfer/)
    expect(() => buildSwapLeveragePlan({ ...base, swap: quote(loanToken, collateralToken, 3_000n, 3_000n) })).toThrow(/stale/)
    expect(() => buildSwapLeveragePlan({ ...base, flashAssets: 9_000n, swap: quote(loanToken, collateralToken, 10_000n, 10_000n) })).toThrow(/liquidatable/)
    expect(() => buildSwapLeveragePlan({ ...base, swap: quote(collateralToken, loanToken, 4_000n, 4_000n) })).toThrow(/tokens/)
  })
})

describe('swap deleverage plan', () => {
  // 10_000 collateral, 5_000 debt (shares are 1e6 per asset).
  const levered = () => position(10_000n, 5_000_000_000n)

  it('repays all debt by shares when the swap covers it and sweeps the surplus', () => {
    const plan = buildSwapDeleveragePlan({
      ...common, position: levered(), collateralAssets: 10_000n,
      swap: quote(collateralToken, loanToken, 10_000n, 10_000n), flashBufferBps: 30n, repaySlippageBps: 30n,
    })
    const flash = plan.actions.find((a) => a.type === 'morphoFlashLoan')!
    const callback = flash.type === 'morphoFlashLoan' ? flash.args[2] : []
    expect(callback.map((a) => a.type)).toEqual(['morphoRepay', 'morphoWithdrawCollateral', 'paraswapSell'])
    const repay = callback[0]!
    const price = 1_003n * 10n ** 18n
    expect(repay.args).toEqual([params, 0n, maxUint256, price, account, [], false])
    expect(callback[1]!.type === 'morphoWithdrawCollateral' && callback[1]!.args[2]).toBe(bundler3.paraswapAdapter)
    expect(plan.flashAssets).toBe(5_015n)
    expect(plan.finalPosition.borrowShares).toBe(0n)
    expect(plan.finalPosition.collateral).toBe(0n)
    const sweeps = plan.actions.filter((a) => a.type === 'erc20Transfer')
    expect(sweeps.map((a) => a.args[2])).toEqual([maxUint256, maxUint256])
  })

  it('keeps a finite repayment price for one remaining share', () => {
    const plan = buildSwapDeleveragePlan({
      ...common, position: position(100n, 1n), collateralAssets: 100n,
      swap: quote(collateralToken, loanToken, 100n, 100n), flashBufferBps: 30n, repaySlippageBps: 30n,
    })
    const flash = plan.actions.find(a => a.type === 'morphoFlashLoan')!
    expect(flash.args[2][0]!.args).toEqual([params, 0n, maxUint256, 1_003n * 10n ** 24n, account, [], false])
  })

  it('repays live shares even when retaining collateral under the debt-free exemption', () => {
    const plan = buildSwapDeleveragePlan({
      ...common, position: levered(), collateralAssets: 6_000n,
      swap: quote(collateralToken, loanToken, 6_000n, 6_000n), flashBufferBps: 30n, repaySlippageBps: 0n,
    })
    const flash = plan.actions.find(a => a.type === 'morphoFlashLoan')!
    expect(flash.args[2][0]!.args).toEqual([params, 0n, maxUint256, 10n ** 21n, account, [], false])
    expect(plan.finalPosition.collateral).toBe(4_000n)
    expect(plan.finalPosition.borrowShares).toBe(0n)
  })

  it('partially repays with the minimum swap output and refuses unhealthy withdrawals', () => {
    const plan = buildSwapDeleveragePlan({
      ...common, position: levered(), collateralAssets: 2_000n,
      swap: quote(collateralToken, loanToken, 2_000n, 2_000n), flashBufferBps: 30n, repaySlippageBps: 30n,
    })
    expect(plan.flashAssets).toBe(1_990n)
    const flash = plan.actions.find(a => a.type === 'morphoFlashLoan')!
    expect(flash.args[2][0]!.args.slice(1, 3)).toEqual([1_990n, 0n])
    expect(plan.finalPosition.collateral).toBe(8_000n)
    expect(plan.finalPosition.borrowAssets).toBeLessThanOrEqual(3_011n)
    expect(() => buildSwapDeleveragePlan({
      ...common, position: levered(), collateralAssets: 9_000n,
      swap: quote(collateralToken, loanToken, 9_000n, 1_000n), flashBufferBps: 30n, repaySlippageBps: 30n,
    })).toThrow(/liquidatable/)
  })
})

describe('position immutability', () => {
  it('does not mutate the caller position when simulating collateral supply', () => {
    const base = position()
    buildSwapLeveragePlan({
      ...common, position: base, walletAssets: 1_000n, flashAssets: 3_000n,
      swap: quote(loanToken, collateralToken, 4_000n, 4_000n), borrowSlippageBps: 30n,
    })
    expect(base.collateral).toBe(0n)
  })
})

describe('debt-free exit', () => {
  it('checks for new debt by withdrawing all collateral before returning unsold tokens', () => {
    const plan = buildSwapDeleveragePlan({
      ...common, position: position(5_000n), collateralAssets: 2_000n,
      swap: quote(collateralToken, loanToken, 2_000n, 2_000n), flashBufferBps: 30n, repaySlippageBps: 30n,
    })
    expect(plan.actions.slice(1, 4)).toEqual([
      { type: 'morphoWithdrawCollateral', args: [params, maxUint256, bundler3.generalAdapter1, false] },
      { type: 'erc20Transfer', args: [collateralToken, bundler3.paraswapAdapter, 2_000n, bundler3.generalAdapter1, false] },
      { type: 'morphoSupplyCollateral', args: [params, maxUint256, account, [], false] },
    ])
    expect(plan.finalPosition.collateral).toBe(3_000n)
  })

  it('withdraws and sells collateral without a flash loan or repay when there is no debt', () => {
    const plan = buildSwapDeleveragePlan({
      ...common, position: position(5_000n, 0n), collateralAssets: 5_000n,
      swap: quote(collateralToken, loanToken, 5_000n, 5_000n), flashBufferBps: 30n, repaySlippageBps: 30n,
    })
    expect(plan.actions.map((a) => a.type)).not.toContain('morphoFlashLoan')
    expect(plan.actions.map((a) => a.type)).not.toContain('morphoRepay')
    expect(plan.flashAssets).toBe(0n)
    expect(plan.finalPosition.collateral).toBe(0n)
  })
})
