import {
  encodeFunctionData, erc20Abi, erc4626Abi, getAddress, isAddressEqual, maxUint256, parseAbi, toHex, zeroAddress,
  type Address, type PublicClient,
} from 'viem'
import { minimumMessage, readLiquidityMinimum } from '../lending/fluidLiquidity'
import { latestBlock, type ActionPlan } from '@/lib/tx/guarded'
import { vaultSettlement } from '@/lib/tx/settlement'
import { protectedSteps, roundingRisk, shareLimits, vaultBundler, type Conversion } from './shareProtection'
import { planVaultAction, type VaultAction } from './vaultActions'

const extraAbi = parseAbi([
  'function withdrawQueueLength() view returns (uint256)',
  'function MOOLAH() view returns (address)',
  'function paused() view returns (bool)',
  'function getData() view returns (address liquidity)',
  'function minDeposit() view returns (uint256)',
  'function EVC() view returns (address)',
  'function getAccountOwner(address) view returns (address)',
  'function isLockdownMode(bytes19) view returns (bool)',
  'function getControllers(address) view returns (address[])',
  'function batch((address targetContract,address onBehalfOfAccount,uint256 value,bytes data)[] items) payable',
])
export type EarnTarget = {
  chainId: number; vault: Address; asset: Address; decimals: number; kind: string; user: Address; subId: number
}

export function subAccount(user: Address, id: number) {
  if (!Number.isInteger(id) || id < 0 || id > 255) throw new Error('Choose an EVC sub-account from 0 to 255.')
  return getAddress(toHex(BigInt(user) ^ BigInt(id), { size: 20 }))
}

export async function readEarn(client: PublicClient, target: EarnTarget) {
  const { vault, asset, decimals, kind, user, subId } = target
  const euler = kind === 'Euler EVK' || kind === 'Euler Earn'
  const queued = kind === 'Euler Earn' || kind === 'Lista vault'
  const v2 = kind === 'Morpho V2'
  if (!euler && !queued && !v2 && kind !== 'Morpho V1' && kind !== 'Spark Savings' && kind !== 'Fluid fToken') throw new Error('Unsupported vault type.')
  if (!euler && subId) throw new Error('Sub-accounts are only supported on Euler.')
  if (/^0x(e{40}|0{40})$/i.test(asset)) throw new Error('Native deposits are unsupported. Use a wrapped token.')
  const owner = subAccount(user, subId)
  const blockNumber = await latestBlock(client)
  const base = { address: vault, abi: erc4626Abi }
  // Fluid computes the Liquidity withdrawal limit internally. Lista and Euler Earn simulate
  // their queues inside maxWithdraw/maxRedeem, including liquidity of each strategy.
  const [underlying, scale, assetBalance, shares, depositCap, withdrawalCap, redeemCap, shareDecimals] = await client.multicall({
    blockNumber, allowFailure: false, contracts: [
      { ...base, functionName: 'asset' },
      { address: asset, abi: erc20Abi, functionName: 'decimals' },
      { address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
      { ...base, functionName: 'balanceOf', args: [owner] },
      { ...base, functionName: 'maxDeposit', args: [owner] },
      { ...base, functionName: 'maxWithdraw', args: [owner] },
      { ...base, functionName: 'maxRedeem', args: [owner] },
      { address: vault, abi: erc20Abi, functionName: 'decimals' },
    ],
  })
  if (!isAddressEqual(asset, underlying) || decimals !== scale) throw new Error('Listed asset or decimals do not match this vault.')
  const [userAssets, queue, evc, minimum, moolah, liquidityMinimum] = await Promise.all([
    shares ? client.readContract({ ...base, blockNumber, functionName: 'previewRedeem', args: [shares] }) : 0n,
    queued ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'withdrawQueueLength' }) : undefined,
    euler ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'EVC' }) : undefined,
    kind === 'Fluid fToken' ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'minDeposit' }) : 0n,
    kind === 'Lista vault' ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'MOOLAH' }) : undefined,
    kind === 'Fluid fToken' ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'getData' })
      .then(liquidity => readLiquidityMinimum(client, blockNumber, liquidity, asset, decimals)) : undefined,
  ])
  if (moolah && await client.readContract({ blockNumber, address: moolah, abi: extraAbi, functionName: 'paused' })) {
    throw new Error('Lista Moolah is paused.')
  }
  let controlled = false
  if (evc) {
    const connector = { address: evc, abi: extraAbi }
    const [registered, locked, controllers] = await client.multicall({
      blockNumber, allowFailure: false, contracts: [
        { ...connector, functionName: 'getAccountOwner', args: [owner] },
        { ...connector, functionName: 'isLockdownMode', args: [user.slice(0, 40) as Address] },
        { ...connector, functionName: 'getControllers', args: [owner] },
      ],
    })
    if (locked) throw new Error('EVC account is in lockdown mode.')
    if (registered !== zeroAddress && !isAddressEqual(registered, user)) throw new Error('EVC prefix belongs to another wallet.')
    controlled = controllers.length > 0
  }
  // Morpho V2 deliberately reports zero maxima. The detail view additionally
  // limits withdrawals by indexed liquidity. Simulate the exact bundle on-chain.
  const maxDeposit = v2 ? maxUint256 : depositCap
  const maxWithdraw = v2 ? userAssets : withdrawalCap
  const maxRedeem = v2 ? shares : redeemCap
  // MetaMorpho-style vaults convert the floored asset limit back to shares, rounding
  // down twice. Accept only this exact shortfall, never a zero or illiquid redemption.
  const rounded = (queued || kind === 'Morpho V1') && maxRedeem > 0n && maxRedeem < shares && maxWithdraw === userAssets &&
    maxRedeem === await client.readContract({ ...base, blockNumber, functionName: 'convertToShares', args: [userAssets] })
  return { ...target, owner, shareDecimals, assetBalance, shares, maxDeposit, maxWithdraw, maxRedeem, userAssets, queue, evc, minimum, liquidityMinimum, controlled, rounded, blockNumber }
}

export type EarnState = Awaited<ReturnType<typeof readEarn>>
export type EarnInput = { action: VaultAction; amount: bigint; isMax: boolean; symbol?: string; requested?: bigint }
const deny = (error: string): ActionPlan => ({ steps: [], error })

export function planEarn(state: EarnState, input: EarnInput): ActionPlan {
  const { owner, user, vault, kind, shares, maxRedeem, maxWithdraw, maxDeposit, userAssets, evc } = state
  const { action } = input
  const all = action === 'withdraw' && input.isMax
  const amount = all ? userAssets : input.amount
  if (amount && state.liquidityMinimum && amount < state.liquidityMinimum) {
    return deny(minimumMessage(state.liquidityMinimum, state.decimals, input.symbol ?? 'tokens'))
  }
  if (action === 'deposit') {
    if (amount && amount < state.minimum) return deny('Below Fluid minimum deposit.')
    if (amount > maxDeposit || !maxDeposit) return deny('Deposits disabled or above maxDeposit.')
  } else {
    if (state.queue === 0n) return deny('The withdrawal queue is empty.')
    if (all && shares && !maxRedeem) return deny(state.controlled ? 'EVC controller restricts withdrawals.' :
      `${kind} does not allow synchronous redemption now. Check liquidity and withdrawal limits.`)
    if (amount > maxWithdraw || (all && maxRedeem < shares && !state.rounded)) {
      return deny(kind === 'Fluid fToken' ? 'Exceeds Fluid withdrawal limit or cash.' :
        state.queue != null ? 'Insufficient liquidity in the withdrawal queue.' : 'Exceeds vault redemption limits.')
    }
  }
  const plan = planVaultAction({ ...state, ...input, amount, isMax: all, owner })
  if (evc) {
    // Deposit spends the wallet's underlying, crediting the selected account. Withdrawal
    // authenticates that account and always pays the wallet, never a derived address.
    for (const step of plan.steps) if (step.kind === 'call') {
      const data = encodeFunctionData(step.call)
      step.call = { address: evc, abi: extraAbi, functionName: 'batch', args: [[{
        targetContract: vault, onBehalfOfAccount: action === 'deposit' ? user : owner, value: 0n, data,
      }]] }
    }
  }
  return { ...plan, confirmedAmount: all ? shares : amount }
}

export type EarnPlan = ActionPlan & { conversion?: Conversion; limits?: ReturnType<typeof shareLimits> }

export async function quoteEarn(client: PublicClient, state: EarnState, input: EarnInput, confirmed?: EarnPlan): Promise<EarnPlan> {
  const plan = planEarn(state, input)
  if (!plan.steps.length) return plan
  const { vault, blockNumber, chainId } = state
  const read = (functionName: 'previewDeposit' | 'previewWithdraw' | 'previewRedeem', amount: bigint) =>
    client.readContract({ address: vault, blockNumber, abi: erc4626Abi, functionName, args: [amount] })
  const deposit = input.action === 'deposit'
  const operation = deposit ? 'deposit' : input.isMax ? 'redeem' : 'withdraw'
  const assets = operation === 'redeem' ? state.userAssets : input.amount
  const shares = operation === 'redeem' ? state.shares : await read(deposit ? 'previewDeposit' : 'previewWithdraw', assets)
  // maxRedeem limits share-denominated exits only. previewWithdraw rounds the burn up.
  if (!deposit && shares > state.shares) {
    return deny('Exceeds your share balance.')
  }
  const remaining = state.shares + (deposit ? shares : -shares)
  const redeem = (n: bigint) => n ? read('previewRedeem', n) : 0n
  const value = operation === 'redeem' ? state.userAssets : redeem(shares)
  const [redeemable, nextAssets] = await Promise.all([value, remaining === shares ? value : redeem(remaining)])
  const rounding = deposit ? roundingRisk(assets, redeemable) : roundingRisk(state.userAssets - nextAssets, assets)
  const conversion = { operation, shares, assets, redeemable, nextAssets, rounding } satisfies Conversion
  if (!shares || !redeemable || rounding === 'block') {
    return { ...deny('Amount too small. Rounding would lose at least 1% or return zero.'), conversion }
  }
  if (!state.evc && vaultBundler(chainId)) {
    // A refresh must test the original signed price, never move the limit with the quote.
    const limits = confirmed?.limits ?? shareLimits(conversion, state.shares)
    if (!limits.price) return deny('Share price too small for on-chain protection.')
    if (operation === 'withdraw' && limits.transfer > state.shares) return deny('Share balance changed. Review the new preview.')
    plan.steps = protectedSteps(chainId, vault, state.asset, state.user, conversion, limits)
    return finish(limits, vaultBundler(chainId)!.generalAdapter1)
  }
  return finish()

  function finish(limits?: ReturnType<typeof shareLimits>, adapter?: Address) {
    if (!deposit) for (const step of plan.steps) if (step.kind === 'call') {
      step.settle = vaultSettlement(vault, state.user, state.decimals, input.symbol ?? 'tokens', input.requested ?? input.amount,
        adapter && limits && operation === 'withdraw' ? { adapter, sent: limits.transfer, decimals: state.shareDecimals } : undefined)
    }
    return { ...plan, limits, conversion, ...outcomes(conversion) }
  }
}

function outcomes({ operation, shares, assets, redeemable }: Conversion) {
  return operation === 'deposit'
    ? { sharesReceived: shares, assetsReceived: redeemable }
    : { sharesSpent: shares, assetsReceived: assets }
}
