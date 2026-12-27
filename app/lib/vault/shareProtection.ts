import type { ChainId } from '@morpho-org/blue-sdk'
import { BundlerAction, bundler3Abi } from '@morpho-org/bundler-sdk-viem'
import { maxUint256, type Address } from 'viem'
import { requireBundler3 } from '../../../sdk/morphoBundlerOfficial'
import { maximumIn, minimumOut } from '../tx/outcomes'
import type { TxStep } from '../tx/useTxFlow'

const RAY = 10n ** 27n
const ceil = (a: bigint, b: bigint) => (a + b - 1n) / b

export function vaultBundler(chainId: number) {
  try {
    return requireBundler3(chainId)
  } catch {
    return undefined
  }
}

export function roundingRisk(cost: bigint, value: bigint) {
  const loss = cost - value
  if (cost <= 0n || loss <= 0n) return
  if (loss * 100n >= cost) return 'block'
  if (loss * 1000n >= cost) return 'warn'
}

export type Conversion = {
  operation: 'deposit' | 'withdraw' | 'redeem'
  assets: bigint
  shares: bigint
  redeemable: bigint
  nextAssets: bigint
  rounding?: ReturnType<typeof roundingRisk>
}

// GA1 divides up on deposits and down on exits. First bound the integer
// output, then express that boundary in the same units and direction as GA1.
export function shareLimits({ operation, assets, shares }: Conversion, balance: bigint) {
  if (operation === 'deposit') {
    const minimum = minimumOut(shares)
    const price = ceil(assets * RAY, minimum)
    // With different token decimals multiple share counts may have the same
    // E27 price. Tighten by one tick if the first unacceptable count also fits.
    const executable = price * (minimum - 1n) >= assets * RAY ? price - 1n : price
    return { transfer: assets, price: executable, minimumShares: executable ? ceil(assets * RAY, executable) : undefined }
  }
  if (operation === 'redeem') {
    const minimum = minimumOut(assets)
    const price = minimum * RAY / shares
    return { transfer: shares, price: price * shares <= (minimum - 1n) * RAY ? price + 1n : price }
  }
  const transfer = maximumIn(shares) < balance ? maximumIn(shares) : balance
  return { transfer, price: assets * RAY / transfer }
}

export function protectedSteps(chainId: ChainId, vault: Address, asset: Address, user: Address,
  conversion: Conversion, limits: ReturnType<typeof shareLimits>): TxStep[] {
  const { generalAdapter1: adapter, bundler3 } = requireBundler3(chainId)
  const { operation, assets, shares } = conversion
  const { transfer, price } = limits
  if (transfer <= 0n || transfer >= maxUint256) throw Error('An exact wallet transfer is required.')
  const token = operation === 'deposit' ? asset : vault
  const calls = BundlerAction.erc20TransferFrom(chainId, token, transfer, adapter)
  if (operation === 'deposit') {
    calls.push(...BundlerAction.erc4626Deposit(chainId, vault, assets, price, user))
  } else if (operation === 'redeem') {
    calls.push(...BundlerAction.erc4626Redeem(chainId, vault, shares, price, user, adapter))
  } else {
    calls.push(...BundlerAction.erc4626Withdraw(chainId, vault, assets, price, user, adapter))
    // The burn can change after signing. A fixed refund would strand shares on an
    // improved fill or consume old balances on a worse fill. GA1 has no delta sweep.
    calls.push(...BundlerAction.erc20Transfer(vault, user, maxUint256, adapter))
  }
  return [
    { kind: 'approve', token, spender: adapter, amount: transfer, label: 'Approve GeneralAdapter1' },
    { kind: 'call', label: 'Execute protected ' + operation,
      call: { address: bundler3, abi: bundler3Abi, functionName: 'multicall', args: [calls] } },
  ]
}
